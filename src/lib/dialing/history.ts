import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { callAttempts, leads } from "@/db/schema";
import type { SignalKind } from "./comments";
import { buildPickupModel, emptyTallies, stateForKinds, type PickupModel, type PickupState, type Tally } from "./model";
import { isOutcome, outcomeDefinition, type Outcome } from "./outcomes";

/**
 * This app's own finished calls, counted for the pickup model.
 *
 * The SQL side of ./model.ts: it reads `call_attempts` and hands back counts,
 * and ./model.ts does the arithmetic. Every call is counted against the state
 * its lead was in *before* the call, worked out only from the calls that came
 * before it — never from anything recorded afterwards.
 *
 * Three kinds of call are left out, each to keep a later fact from leaking
 * into an earlier estimate or to keep the counts about the same question:
 *
 *   - Calls to leads that carry team notes. A re-import rewrites those notes
 *     (services/imports.ts), so the notes on a lead today may have been written
 *     after our call. Leads without notes have nothing to rewrite.
 *   - Calls to the alternate number. The queue only ever picks the main one.
 *   - Calls whose outcome says nothing about pickup ("other"), and every call
 *     after an outcome that closed the lead, which the queue would never make.
 */

/** Our outcomes as the model reads them. Anything missing reads as no result. */
const OUTCOME_KINDS: Partial<Record<Outcome, SignalKind>> = {
  busy: "busy",
  no_answer: "no_answer",
  voicemail: "voicemail_left",
};

/** Picked up (1), not picked up (0), or unknown (null). */
export function pickedUp(outcome: Outcome): 0 | 1 | null {
  if (outcomeDefinition(outcome).reached) return 1;
  return outcome === "other" ? null : 0;
}

/** What a lead's last outcome makes its state, ignoring team notes. */
export function stateAfter(outcome: Outcome | null): PickupState {
  const kind = outcome ? OUTCOME_KINDS[outcome] : undefined;
  return stateForKinds(kind ? [kind] : []);
}

export type OwnCall = {
  leadId: number;
  outcome: string | null;
  phoneNumber: string;
  phoneSecondary: string | null;
  /** Whether the lead carries a comment or colleague notes today. */
  hasNotes: boolean;
};

/**
 * Count calls by the state their lead was in beforehand.
 *
 * `calls` must be in the order they were made for each lead (attempt number,
 * then id). The state before a call is taken from the outcome of the lead's
 * previous finished call — exactly what `leads.last_outcome` held when the
 * queue offered it.
 */
export function tallyOwnCalls(calls: readonly OwnCall[]): Record<PickupState, Tally> {
  const tallies = emptyTallies();
  let leadId: number | null = null;
  let previous: Outcome | null = null;
  let closed = false;

  for (const call of calls) {
    if (call.leadId !== leadId) {
      leadId = call.leadId;
      previous = null;
      closed = false;
    }
    if (closed || call.hasNotes || !isOutcome(call.outcome)) continue;

    const alternate = Boolean(call.phoneSecondary) && call.phoneNumber === call.phoneSecondary;
    const y = pickedUp(call.outcome);
    if (!alternate && y !== null) {
      const tally = tallies[stateAfter(previous)];
      tally.dials += 1;
      tally.pickups += y;
    }

    previous = call.outcome;
    if (!outcomeDefinition(call.outcome).retryable) closed = true;
  }

  return tallies;
}

function readOwnCalls(): OwnCall[] {
  const hasNotes = sql<number>`(COALESCE(${leads.notes}, '') <> '' OR COALESCE(${leads.coworkerNotes}, '') <> '')`;
  return getDb()
    .select({
      leadId: callAttempts.leadId,
      outcome: callAttempts.outcome,
      phoneNumber: callAttempts.phoneNumber,
      phoneSecondary: leads.phoneSecondary,
      hasNotes,
    })
    .from(callAttempts)
    .innerJoin(leads, eq(leads.id, callAttempts.leadId))
    .where(and(eq(callAttempts.callState, "ENDED"), isNotNull(callAttempts.outcome)))
    .orderBy(asc(callAttempts.leadId), asc(callAttempts.attemptNumber), asc(callAttempts.id))
    .all()
    .map((row) => ({ ...row, hasNotes: Boolean(row.hasNotes) }));
}

let cached: { model: PickupModel; signature: string } | null = null;

/**
 * Whether anything the counts depend on has changed.
 *
 * Finished calls are counted, so their number and the newest id catch a new
 * call, a deleted list and a cleared history. An outcome written onto a call
 * that had already ended changes neither, which is why recording a
 * disposition also calls {@link invalidatePickupModel}.
 */
function finishedCalls(): { count: number; signature: string } {
  const row = getDb()
    .select({ count: sql<number>`count(*)`, newest: sql<number | null>`max(${callAttempts.id})` })
    .from(callAttempts)
    .where(eq(callAttempts.callState, "ENDED"))
    .get();
  const count = row?.count ?? 0;
  return { count, signature: `${count}:${row?.newest ?? 0}` };
}

/**
 * The model with this app's calls counted in.
 *
 * Rebuilt only when the call history has changed, so the queue — which asks
 * once a second while a call is up — normally gets the same object back, and
 * the estimates memoized on it.
 */
export function pickupModel(): PickupModel {
  const { count, signature } = finishedCalls();
  if (cached?.signature === signature) return cached.model;
  cached = { model: buildPickupModel(tallyOwnCalls(readOwnCalls()), count), signature };
  return cached.model;
}

/** Forget the counts; the next read rebuilds them. */
export function invalidatePickupModel(): void {
  cached = null;
}
