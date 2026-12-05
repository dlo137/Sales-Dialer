import { desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { callAttempts, leadNotes, leads, type CallAttempt } from "@/db/schema";
import { track, trackError } from "@/lib/analytics";
import { getCallProvider, type CallStatusUpdate } from "@/lib/calling";
import { callerIdUnverifiedResult, isCallerIdReady, type CallerIdUnverifiedResult } from "@/lib/callerId/state";
import { getRegisteredPhone } from "@/services/account";
import { captureCallReport } from "@/services/callerId";
import { isPhoneSuppressed } from "@/lib/dialing/engine";
import { parsePhone } from "@/lib/phone";
import { decorate } from "@/services/leads";
import { beginCallDiagnostics, recordCallStep } from "@/lib/calling/diagnostics";
import { classifyCallEnding } from "@/lib/calling/endings";
import {
  callLimitResult,
  checkCallAllowed,
  isListLocked,
  listLockedResult,
  type ListLockedResult,
  recordFreeCall,
  refundFreeCall,
  type CallLimitResult,
} from "@/lib/entitlements/freeTier";
import { assertDialable } from "@/lib/dialing/engine";
import { invalidatePickupModel } from "@/lib/dialing/history";
import type { Outcome, Temperature } from "@/lib/dialing/outcomes";
import {
  nextLineForLead,
  planNextAction,
  resolveAfterAttempt,
  type NextAction,
} from "@/lib/dialing/rules";
import { getSettings } from "./settings";
import { suppressPhone } from "./suppression";

/**
 * The call lifecycle.
 *
 * The flow is: record the attempt -> hand the number to a provider -> the user
 * records what happened. Which provider carries the call is decided by the
 * build (see `@/lib/calling`), and nothing in this file depends on the answer:
 * the attempt rules, the counting and the rollbacks are identical either way.
 *
 * With the OS dialer nothing about the call can be observed, so `callState`
 * only ever moves DIALING -> ENDED and the duration is measured from when the
 * app was left to when the disposition is recorded. Twilio does report
 * progress, and it lands in `providerStatus` / `answeredAt` — but it still does
 * not close the attempt. Only `recordDisposition` does that, so a call that
 * drops still waits for the user to say what happened.
 *
 * Attempt counting happens here, in one place, so the two-attempt rule holds
 * exactly as it did on the server.
 */

export type CallError =
  | { ok: false; code: string; message: string }
  | CallLimitResult
  | ListLockedResult
  | CallerIdUnverifiedResult;

/**
 * In-app calls show the user's own number, so they wait for it to be
 * verified (unless the server falls back to the shared number). A call
 * handed to the phone's own dialer already shows the phone's number.
 */
function callerIdBlocks(): boolean {
  return getCallProvider().name === "twilio" && !isCallerIdReady(getRegisteredPhone());
}
export type CallStarted = { ok: true; attempt: CallAttempt; phone: string };

/** The attempt currently out at the dialer, if any. */
export function activeAttemptForLead(leadId: number): CallAttempt | null {
  return (
    getDb()
      .select()
      .from(callAttempts)
      .where(sql`${callAttempts.leadId} = ${leadId} AND ${callAttempts.callState} = 'DIALING'`)
      .orderBy(desc(callAttempts.id))
      .limit(1)
      .get() ?? null
  );
}

export function anyActiveAttempt(): CallAttempt | null {
  return (
    getDb()
      .select()
      .from(callAttempts)
      .where(eq(callAttempts.callState, "DIALING"))
      .orderBy(desc(callAttempts.id))
      .limit(1)
      .get() ?? null
  );
}

export function getAttempt(id: number): CallAttempt | null {
  return getDb().select().from(callAttempts).where(eq(callAttempts.id, id)).get() ?? null;
}

/**
 * How long the call actually lasted, when the provider was able to say.
 *
 * Twilio reports both ends of the call, so `answeredAt -> endedAt` is real talk
 * time, and a call that ended without ever being answered — declined, busy,
 * straight to voicemail rejection — lasted zero seconds no matter how long the
 * user sat looking at the dialer.
 *
 * Returns null for the OS dialer, which reports neither, so that path keeps
 * measuring the way it always has.
 */
function reportedDuration(attempt: CallAttempt): number | null {
  if (attempt.endedAt === null) return null;
  if (!attempt.answeredAt) return 0;
  return Math.max(0, attempt.endedAt - attempt.answeredAt);
}

/**
 * Fold a provider's progress report into the attempt row.
 *
 * Only ever writes the provider columns and the two timestamps — never
 * `callState` or `outcome`, which stay the disposition's business.
 *
 * Called from native Twilio events, so it swallows its own errors: a failed
 * write here is a lost status string, and must not become an unhandled
 * rejection in the middle of a live call. Fields absent from the update are
 * left alone, so a later event reporting no SID cannot erase one already
 * captured.
 */
function applyCallStatus(attemptId: number, update: CallStatusUpdate): void {
  const patch: Record<string, unknown> = {};

  if (update.providerCallId) patch.providerCallId = update.providerCallId;
  if (update.providerStatus) patch.providerStatus = update.providerStatus;
  if (update.answeredAt !== undefined) patch.answeredAt = update.answeredAt;
  if (update.endedAt !== undefined) patch.endedAt = update.endedAt;
  if (update.errorMessage) {
    // The code lives in the message rather than a new column: it has to be
    // visible wherever the message already is, and the schema stays put.
    patch.errorMessage =
      update.errorCode !== undefined && !update.errorMessage.startsWith("[")
        ? `[${update.errorCode}] ${update.errorMessage}`
        : update.errorMessage;
  }

  if (Object.keys(patch).length === 0) return;

  try {
    const before = update.errorMessage ? getAttempt(attemptId) : null;
    getDb().update(callAttempts).set(patch).where(eq(callAttempts.id, attemptId)).run();

    // A fault before anyone answered is ours, not the user's: the free call it
    // used is given back. Only on the first error reported for the attempt.
    if (
      before &&
      before.errorMessage === null &&
      before.answeredAt === null &&
      update.answeredAt === undefined &&
      classifyCallEnding(update.errorCode).kind === "error"
    ) {
      refundFreeCall();
    }
  } catch {
    // Status is a nicety; the attempt record itself is already correct.
  }

  // Once an in-app call is over, fetch which number it showed and its STIR
  // attestation, for the diagnostics. Once per attempt.
  if (update.endedAt !== undefined && !reportRequested.has(attemptId)) {
    const row = getAttempt(attemptId);
    if (row?.provider === "twilio" && row.providerCallId) {
      reportRequested.add(attemptId);
      void captureCallReport(attemptId, row.providerCallId).catch(() => undefined);
    }
  }
}

/** Attempts whose caller-ID report has been asked for this launch. */
const reportRequested = new Set<number>();

/**
 * Close attempts left DIALING that nothing can reach any more.
 *
 * An attempt stays DIALING until a disposition is recorded, and the dialer can
 * only ever disposition the lead currently on screen. So anything still open
 * for a *different* lead — the app was force-quit during a call, or the phone
 * killed it in the background — is unreachable, and because `startCall` allows
 * only one call at a time, a single orphan blocks every future call with
 * "Another call is still open" and there is no way out from the UI.
 *
 * These are closed rather than cancelled: the dialer really was handed the
 * number, so the attempt counted and stays on the lead's record. The outcome
 * is left null because nobody ever said what happened.
 *
 * Pass the lead on screen as `keepLeadId` so its attempt survives and can
 * still be dispositioned.
 */
/**
 * When this launch of the app began.
 *
 * An attempt still marked DIALING from before this moment cannot be live: the
 * provider's handle to the call is module state that died with the previous
 * process. That makes "started before we did" a precise, safe test for an
 * abandoned attempt, with no guessing at how long a call might legitimately run.
 */
const PROCESS_STARTED_AT = Math.floor(Date.now() / 1000);

/** Nothing is a phone call for this long; a cap for a very long-lived process. */
const MAX_PLAUSIBLE_CALL_SECONDS = 4 * 60 * 60;

/**
 * Close an open attempt without an outcome: the call happened and still
 * counts, it just has no recorded result. Keeps any end time and duration the
 * provider already reported.
 */
function closeWithoutOutcome(attempt: CallAttempt, now: number): void {
  getDb()
    .update(callAttempts)
    .set({
      callState: "ENDED",
      endedAt: attempt.endedAt ?? now,
      durationSeconds:
        reportedDuration(attempt) ?? (attempt.startedAt ? Math.max(0, now - attempt.startedAt) : 0),
    })
    .where(eq(callAttempts.id, attempt.id))
    .run();
}

/**
 * Close attempts that cannot possibly still be running.
 *
 * `anyActiveAttempt` blocks a new call whenever any row is DIALING, so a single
 * orphan — the app force-quit mid-call — used to block calling from every
 * screen forever. The dialer reaped on mount, but the lead and follow-up
 * screens never did, so a call from those was refused with "Another call is
 * still open" and no way out.
 *
 * Runs inside `startCall`, so every screen is covered by the one call path.
 */
export function reapUnreachableAttempts(): number {
  const db = getDb();
  const now = Math.floor(Date.now() / 1000);

  const open = db.select().from(callAttempts).where(eq(callAttempts.callState, "DIALING")).all();

  const dead = open.filter((attempt) => {
    const started = attempt.startedAt ?? attempt.createdAt ?? 0;
    return started < PROCESS_STARTED_AT || now - started > MAX_PLAUSIBLE_CALL_SECONDS;
  });

  for (const attempt of dead) closeWithoutOutcome(attempt, now);

  if (dead.length > 0) recordCallStep("reaped unreachable attempts", { count: dead.length });
  return dead.length;
}

export function reapAbandonedAttempts(keepLeadId?: number): number {
  const db = getDb();
  const open = db
    .select()
    .from(callAttempts)
    .where(eq(callAttempts.callState, "DIALING"))
    .all();

  const stale = keepLeadId === undefined ? open : open.filter((a) => a.leadId !== keepLeadId);
  if (stale.length === 0) return 0;

  const now = Math.floor(Date.now() / 1000);
  for (const attempt of stale) closeWithoutOutcome(attempt, now);

  return stale.length;
}

/**
 * Begin an attempt and open the system dialer.
 *
 * Eligibility is re-checked here, immediately before the number is handed to
 * the OS — the screen's idea of the queue is never the deciding vote.
 */
export async function startCall(params: {
  leadId: number;
  sessionId?: number;
  line?: "primary" | "secondary";
}): Promise<CallStarted | CallError> {
  const db = getDb();
  const { leadId, sessionId, line = "primary" } = params;

  // Recording starts here rather than on the dialer, so a call from any screen
  // is traced. Starting it on one screen is why the panel stayed empty.
  beginCallDiagnostics(`lead ${leadId}`);

  // An attempt left DIALING by a previous launch is not a call in progress,
  // and must not block this one from any screen.
  reapUnreachableAttempts();

  // Only one call may be out at a time; this is what makes a double-tap safe.
  const existing = anyActiveAttempt();
  if (existing) {
    return existing.leadId === leadId
      ? { ok: false, code: "already_active", message: "This call is already in progress" }
      : { ok: false, code: "call_in_progress", message: "Another call is still open" };
  }

  const check = assertDialable(leadId, line);
  if (!check.ok) {
    return { ok: false, code: check.reason, message: check.message };
  }

  // The free plan's limits, checked before anything is written or dialed.
  if (isListLocked(check.lead.listId)) {
    track("call_blocked", { reason: "list_locked" });
    return listLockedResult();
  }
  if (!checkCallAllowed().allowed) {
    recordCallStep("startCall returned", { ok: false, code: "call_limit" });
    track("call_blocked", { reason: "call_limit" });
    return callLimitResult();
  }
  if (callerIdBlocks()) {
    recordCallStep("startCall returned", { ok: false, code: "caller_id_unverified" });
    track("call_blocked", { reason: "caller_id_unverified" });
    return callerIdUnverifiedResult();
  }

  const { lead, phone } = check;
  const now = Math.floor(Date.now() / 1000);
  const attemptNumber = lead.attemptCount + 1;

  // Asked before anything is written, so a provider that cannot dial at all
  // costs the lead nothing — the guarantee `Linking.canOpenURL` used to give.
  const provider = getCallProvider();
  recordCallStep("provider chosen", { provider: provider.name });

  // Recorded either side of the await: if the app dies inside preflight, the
  // persisted log still shows it was entered and never returned.
  recordCallStep("preflight started");
  let ready;
  try {
    ready = await provider.preflight(phone);
  } catch (error) {
    recordCallStep("exception caught", {
      where: "preflight",
      message: error instanceof Error ? error.message : String(error),
    });
    trackError(error, { where: "call_preflight", provider: provider.name });
    return { ok: false, code: "preflight_threw", message: "The call could not be prepared." };
  }
  recordCallStep("preflight returned", ready.ok ? { ok: true } : { ok: false, code: ready.code });

  if (!ready.ok) {
    recordCallStep("startCall returned", { ok: false, code: ready.code });
    return { ok: false, code: ready.code, message: ready.message };
  }

  const attempt = db
    .insert(callAttempts)
    .values({
      leadId,
      listId: lead.listId,
      sessionId: sessionId ?? null,
      attemptNumber,
      provider: provider.name,
      phoneNumber: phone,
      callState: "DIALING",
      startedAt: now,
      createdAt: now,
    })
    .returning()
    .get();

  recordCallStep("placeCall started", { attemptId: attempt.id });
  let placed;
  try {
    placed = await provider.placeCall({
      phone,
      onStatus: (update) => applyCallStatus(attempt.id, update),
    });
  } catch (error) {
    recordCallStep("exception caught", {
      where: "placeCall",
      message: error instanceof Error ? error.message : String(error),
    });
    trackError(error, { where: "call_place", provider: provider.name });
    db.delete(callAttempts).where(eq(callAttempts.id, attempt.id)).run();
    recordCallStep("startCall returned", { ok: false, code: "place_threw" });
    return { ok: false, code: "place_threw", message: "The call could not be started." };
  }

  recordCallStep("placeCall returned", placed.ok ? { ok: true } : { ok: false, code: placed.code });

  if (!placed.ok) {
    // The call never started, so this must not consume one of the two attempts.
    db.delete(callAttempts).where(eq(callAttempts.id, attempt.id)).run();
    recordCallStep("startCall returned", { ok: false, code: placed.code });
    return { ok: false, code: placed.code, message: placed.message };
  }

  // The attempt only counts once the provider has actually taken the number.
  db.update(leads)
    .set({ attemptCount: attemptNumber, lastCallAt: now, updatedAt: now })
    .where(eq(leads.id, leadId))
    .run();
  // And from the same moment, against the free plan.
  recordFreeCall();

  recordCallStep("startCall returned", {
    ok: true,
    attemptId: attempt.id,
    attemptNumber,
    providerCallId: placed.providerCallId,
  });

  // Twilio can already know the call SID and state here; the OS dialer knows
  // neither, and reports nothing.
  applyCallStatus(attempt.id, {
    providerCallId: placed.providerCallId,
    providerStatus: placed.providerStatus,
  });

  track("call_started", {
    provider: provider.name,
    line,
    attempt_number: attemptNumber,
    in_session: sessionId !== undefined,
  });

  return { ok: true, attempt: getAttempt(attempt.id) ?? attempt, phone };
}

/**
 * Dial the same lead again after coming back from the phone app.
 *
 * The user hung up and wants another try, but the first attempt is still open
 * because they never recorded an outcome. It is closed here with `outcome`
 * left null — a dial that was placed and never dispositioned — and a fresh
 * attempt is opened through `startCall`, so a redial consumes an attempt
 * exactly like the first dial did.
 *
 * Screens must route redials through here rather than opening `tel:`
 * themselves; that shortcut leaves `attemptCount` untouched and quietly
 * sidesteps the max-attempts rule.
 */
export async function redialCall(params: {
  leadId: number;
  sessionId?: number;
  line?: "primary" | "secondary";
}): Promise<CallStarted | CallError> {
  const db = getDb();
  const { leadId, line = "primary" } = params;

  const live = activeAttemptForLead(leadId);
  if (!live) return startCall(params);

  // Check eligibility before closing anything. Closing first would strand the
  // user with an attempt they can no longer record an outcome for whenever the
  // redial is refused — on the last attempt, that is every time.
  const check = assertDialable(leadId, line);
  if (!check.ok) {
    return { ok: false, code: check.reason, message: check.message };
  }
  // Same reason: a redial the free plan refuses must leave the open call alone.
  if (!checkCallAllowed().allowed) return callLimitResult();
  if (callerIdBlocks()) return callerIdUnverifiedResult();

  const now = Math.floor(Date.now() / 1000);
  db.update(callAttempts)
    .set({
      callState: "ENDED",
      endedAt: live.endedAt ?? now,
      durationSeconds:
        reportedDuration(live) ?? (live.startedAt ? Math.max(0, now - live.startedAt) : 0),
    })
    .where(eq(callAttempts.id, live.id))
    .run();

  // With Twilio the previous call is still up and still holding the audio
  // session; dialing over it would leave two live calls. A no-op for the OS
  // dialer, which never held the call in the first place.
  await getCallProvider().endCall();

  return startCall(params);
}

export type DispositionInput = {
  attemptId: number;
  outcome: Outcome;
  note?: string;
  temperature?: Temperature;
  followUpAt?: number | null;
  followUpNote?: string;
  /** Seconds spent on the call, measured by the app while it was backgrounded. */
  durationSeconds?: number;
};

/**
 * Record what happened and let the rules decide the lead's fate.
 *
 * This is the only place a lead's post-call status and `next_attempt_at` are
 * written, so the two-attempt rule cannot be sidestepped from a screen.
 */
/**
 * Which number to call this lead on next, from what has already been dialed.
 *
 * Every screen that starts a call uses this, so opening a lead the dialer had
 * already worked twice calls the alternate rather than the main number for a
 * third time. Returns null when both numbers are spent.
 */
export function nextLineFor(leadId: number): "primary" | "secondary" | null {
  const db = getDb();
  const lead = db.select().from(leads).where(eq(leads.id, leadId)).get();
  if (!lead) return null;

  const attempts = db
    .select({ phoneNumber: callAttempts.phoneNumber })
    .from(callAttempts)
    .where(eq(callAttempts.leadId, leadId))
    .all();

  const secondaryAttempts = lead.phoneSecondary
    ? attempts.filter((row) => row.phoneNumber === lead.phoneSecondary).length
    : 0;

  return nextLineForLead({
    primaryAttempts: attempts.length - secondaryAttempts,
    secondaryAttempts,
    hasSecondary: Boolean(lead.phoneSecondary),
    maxAttempts: getSettings().maxAttempts,
  });
}

export function recordDisposition(
  input: DispositionInput,
): { attempt: CallAttempt; next: NextAction } | null {
  const db = getDb();
  const attempt = getAttempt(input.attemptId);
  if (!attempt) return null;

  // Saying what happened ends the call. With `tel:` the user had already hung
  // up in the phone app before they got back here, so this is a no-op; with
  // Twilio the call is still live in-app and would otherwise keep running as
  // the dialer moves to the next lead. Deliberately not awaited, so recording
  // an outcome stays synchronous for the screen.
  void getCallProvider().endCall();

  const lead = db.select().from(leads).where(eq(leads.id, attempt.leadId)).get();
  if (!lead) return null;

  const { maxAttempts } = getSettings();
  const now = Math.floor(Date.now() / 1000);

  const resolution = resolveAfterAttempt({
    outcome: input.outcome,
    attemptCount: lead.attemptCount,
    maxAttempts,
    nowSeconds: now,
  });

  // The provider's own timestamps win over the screen's stopwatch: that
  // stopwatch measures how long the dialer was open, which with Twilio is not
  // the same as how long the call ran.
  const duration =
    reportedDuration(attempt) ??
    input.durationSeconds ??
    (attempt.startedAt ? Math.max(0, now - attempt.startedAt) : 0);

  const updatedAttempt =
    db
      .update(callAttempts)
      .set({
        outcome: input.outcome,
        callState: "ENDED",
        // Keep the moment the call really ended when the provider recorded it;
        // `now` is when the user got around to saying what happened.
        endedAt: attempt.endedAt ?? now,
        durationSeconds: duration,
      })
      .where(eq(callAttempts.id, attempt.id))
      .returning()
      .get() ?? attempt;

  /**
   * Which numbers have been tried, so the alternate is offered exactly once.
   *
   * Counted from the attempts themselves rather than a flag on the lead: the
   * attempt rows are the record of what was actually dialed, and they survive
   * the app being killed mid-session.
   */
  const attemptsForLead = db
    .select({ phoneNumber: callAttempts.phoneNumber })
    .from(callAttempts)
    .where(eq(callAttempts.leadId, lead.id))
    .all();

  const secondaryAttempts = lead.phoneSecondary
    ? attemptsForLead.filter((row) => row.phoneNumber === lead.phoneSecondary).length
    : 0;

  const next = planNextAction({
    outcome: input.outcome,
    primaryAttempts: attemptsForLead.length - secondaryAttempts,
    secondaryAttempts,
    hasSecondary: Boolean(lead.phoneSecondary),
    maxAttempts,
  });

  const leadUpdates: Record<string, unknown> = {
    status: resolution.status,
    lastOutcome: input.outcome,
    lastCallAt: now,
    /**
     * A lead is worked to exhaustion, so the next attempt on it is due now.
     *
     * There is no waiting period to apply here. `resolution.nextAttemptAt` is
     * null in the other branch by construction — it only carries a time when
     * attempts remain, and attempts remaining is exactly what makes this a
     * retry — so this is the whole of the rule rather than a shortcut past
     * one. The column still holds future times written by older builds, which
     * the queue keeps honouring.
     */
    nextAttemptAt: next.kind === "retry" ? now : null,
    updatedAt: now,
  };

  // The lead is still being worked, so it must not be parked at max_attempts
  // while the alternate number is still to come.
  if (next.kind === "retry") leadUpdates.status = "attempted";

  if (input.temperature) leadUpdates.temperature = input.temperature;
  if (input.followUpAt !== undefined) leadUpdates.followUpAt = input.followUpAt;
  if (input.followUpNote !== undefined) leadUpdates.followUpNote = input.followUpNote || null;

  if (resolution.suppress) {
    leadUpdates.isDnc = true;
    leadUpdates.nextAttemptAt = null;
  }

  db.update(leads).set(leadUpdates).where(eq(leads.id, lead.id)).run();

  // A finished call is new evidence for the pickup estimate. The model notices
  // new calls by itself, but not an outcome written onto a call that had
  // already ended, so it is told.
  invalidatePickupModel();

  // Do Not Call blocks the number everywhere, forever.
  if (resolution.suppress && lead.phonePrimary) {
    suppressPhone(lead.phonePrimary, "Marked Do Not Call during a call");
  }

  if (input.note?.trim()) {
    db.insert(leadNotes)
      .values({
        leadId: lead.id,
        callAttemptId: attempt.id,
        body: input.note.trim(),
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }

  track("call_outcome_recorded", {
    outcome: input.outcome,
    duration_seconds: duration,
    attempt_number: attempt.attemptNumber,
    provider: attempt.provider,
    next_action: next.kind,
    follow_up_scheduled: input.followUpAt != null,
  });

  return { attempt: updatedAttempt, next };
}

/**
 * Leave a call without recording what happened, keeping it on the record.
 *
 * Stopping a session used to cancel the open attempt, which deleted it: a call
 * that really went out vanished from every count, so the home screen looked
 * as if the session had never happened. It now ends like an abandoned call
 * does, counted, with no outcome.
 */
export function endAttemptUnrecorded(attemptId: number): boolean {
  void getCallProvider().endCall();
  const attempt = getAttempt(attemptId);
  if (!attempt || attempt.callState !== "DIALING" || attempt.outcome) return false;
  closeWithoutOutcome(attempt, Math.floor(Date.now() / 1000));
  return true;
}

/**
 * Hang up: end the call and stamp the attempt's end time.
 *
 * Twilio stamps `endedAt` itself when the line drops, but a call handed to
 * the phone app (always the case in Expo Go) reports nothing back, so without
 * this the clock ran on and the call never read as over. The stamp only fills
 * an empty end time, so Twilio's own report is never overwritten. The outcome
 * is left alone: the attempt stays open for the disposition card to close.
 */
export function hangUpAttempt(attemptId: number): boolean {
  void getCallProvider().endCall();

  const attempt = getAttempt(attemptId);
  if (!attempt || attempt.outcome || attempt.endedAt !== null) return false;

  getDb()
    .update(callAttempts)
    .set({ endedAt: Math.floor(Date.now() / 1000) })
    .where(eq(callAttempts.id, attemptId))
    .run();
  return true;
}

/**
 * Abandon an attempt without recording an outcome — used when the user backs
 * out of the dialer without calling. The attempt row and the incremented count
 * are both rolled back, so a mis-tap does not burn an attempt.
 */
export function cancelAttempt(attemptId: number): boolean {
  const db = getDb();
  const attempt = getAttempt(attemptId);
  if (!attempt || attempt.callState !== "DIALING" || attempt.outcome) return false;

  // Backing out of a mis-tap has to hang up the Twilio call too, or the audio
  // outlives the attempt row that was just deleted.
  void getCallProvider().endCall();

  const lead = db.select().from(leads).where(eq(leads.id, attempt.leadId)).get();
  db.delete(callAttempts).where(eq(callAttempts.id, attempt.id)).run();

  if (lead && lead.attemptCount === attempt.attemptNumber) {
    db.update(leads)
      .set({
        attemptCount: Math.max(0, lead.attemptCount - 1),
        updatedAt: Math.floor(Date.now() / 1000),
      })
      .where(eq(leads.id, lead.id))
      .run();
  }

  return true;
}

export type QuickDialResult =
  | { ok: true; phone: string }
  | { ok: false; code: string; message: string }
  | CallLimitResult;

/**
 * Dial a number that is not a lead.
 *
 * For the number written on a napkin: it goes through the same provider, the
 * same Do Not Call check and the same preflight as everything else, so a
 * suppressed number cannot be reached this way either. It writes no attempt
 * row, because there is no lead for one to belong to — this is deliberately a
 * phone call, not a worked lead, and the caller is told as much.
 */
export async function dialNumber(
  raw: string,
  onStatus: (update: CallStatusUpdate) => void,
): Promise<QuickDialResult> {
  const parsed = parsePhone(raw);
  if (!parsed.valid || !parsed.e164) {
    return {
      ok: false,
      code: "invalid_number",
      message: parsed.reason ?? "That is not a valid phone number.",
    };
  }

  if (isPhoneSuppressed(parsed.e164)) {
    return {
      ok: false,
      code: "suppressed",
      message: "That number is on your Do Not Call list.",
    };
  }

  // A quick dial is a real call, so it uses a free call like any other;
  // otherwise the keypad would be a way round the limit.
  if (!checkCallAllowed().allowed) return callLimitResult();
  if (callerIdBlocks()) return callerIdUnverifiedResult();

  const provider = getCallProvider();
  const ready = await provider.preflight(parsed.e164);
  if (!ready.ok) return { ok: false, code: ready.code, message: ready.message };

  const placed = await provider.placeCall({ phone: parsed.e164, onStatus });
  if (!placed.ok) return { ok: false, code: placed.code, message: placed.message };
  recordFreeCall();

  return { ok: true, phone: parsed.e164 };
}

/** Hang up a quick-dialed call. */
export async function endQuickDial(): Promise<void> {
  await getCallProvider().endCall();
}

export type ActiveCallInfo = {
  attemptId: number;
  sessionId: number | null;
  leadId: number;
  name: string;
  phoneDisplay: string;
  startedAt: number;
  providerStatus: string | null;
  answeredAt: number | null;
  endedAt: number | null;
  errorMessage: string | null;
  /** "twilio" when the audio is inside the app. */
  provider: string;
};

/**
 * The call currently in progress, whichever screen is on top.
 *
 * Read from the attempt row rather than the dialer's state, so leaving the
 * dialer does not lose the call: the row is the record of what is happening,
 * and it outlives any screen.
 */
export function activeCallSnapshot(): ActiveCallInfo | null {
  const attempt = anyActiveAttempt();
  if (!attempt) return null;

  const lead = getDb().select().from(leads).where(eq(leads.id, attempt.leadId)).get();
  if (!lead) return null;

  const decorated = decorate(lead);

  return {
    attemptId: attempt.id,
    sessionId: attempt.sessionId,
    leadId: lead.id,
    name: lead.fullName?.trim() || "Unnamed lead",
    phoneDisplay:
      attempt.phoneNumber === lead.phoneSecondary
        ? decorated.phoneSecondaryDisplay
        : decorated.phoneDisplay,
    startedAt: attempt.startedAt ?? attempt.createdAt ?? Math.floor(Date.now() / 1000),
    providerStatus: attempt.providerStatus,
    answeredAt: attempt.answeredAt,
    endedAt: attempt.endedAt,
    errorMessage: attempt.errorMessage,
    provider: attempt.provider,
  };
}
