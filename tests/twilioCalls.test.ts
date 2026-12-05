import { eq } from "drizzle-orm";
import { setCallerIdState } from "@/lib/callerId/state";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { callAttempts, leadLists, leads } from "@/db/schema";
import type { CallProvider, StatusSink } from "@/lib/calling";

/**
 * `calls.ts` against a Twilio-shaped provider.
 *
 * The provider is faked rather than the native module: the thing worth pinning
 * down is that swapping who carries the call changed none of the attempt
 * rules. Every assertion about counting and rollback here has a twin in
 * redial.test.ts running the device path.
 */

let placeCallResult: Awaited<ReturnType<CallProvider["placeCall"]>> = { ok: true };
let preflightResult: Awaited<ReturnType<CallProvider["preflight"]>> = { ok: true };
let capturedStatusSink: StatusSink | null = null;

const endCall = vi.fn(async () => undefined);
const placeCall = vi.fn(async ({ onStatus }: { phone: string; onStatus: StatusSink }) => {
  capturedStatusSink = onStatus;
  return placeCallResult;
});
const preflight = vi.fn(async () => preflightResult);

vi.mock("@/lib/calling", () => ({
  getCallProvider: (): CallProvider => ({ name: "twilio", preflight, placeCall, endCall }),
}));

const { cancelAttempt, reapAbandonedAttempts, recordDisposition, redialCall, startCall } =
  await import("@/services/calls");

const NOW = () => Math.floor(Date.now() / 1000);

let listId: number;

function addLead(overrides: Record<string, unknown> = {}) {
  const now = NOW();
  return getDb()
    .insert(leads)
    .values({
      listId,
      fullName: "Twilio Lead",
      phonePrimary: "+14075550142",
      status: "new",
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
      ...overrides,
    })
    .returning()
    .get();
}

beforeEach(() => {
  const db = getDb();
  db.delete(callAttempts).run();
  db.delete(leads).run();
  db.delete(leadLists).run();

  const now = NOW();
  listId = db
    .insert(leadLists)
    .values({ name: "Twilio", createdAt: now, updatedAt: now })
    .returning()
    .get().id;

  // These tests are about the call itself; the caller-ID gate has its own
  // (callerIdGate.test.ts). The shared-number fallback lets every call through.
  setCallerIdState({ fallback: "shared" });

  placeCall.mockClear();
  preflight.mockClear();
  endCall.mockClear();
  capturedStatusSink = null;
  placeCallResult = { ok: true };
  preflightResult = { ok: true };
});

describe("placing a call through Twilio", () => {
  it("records the provider and the call it started", async () => {
    placeCallResult = { ok: true, providerCallId: "CA123", providerStatus: "connecting" };
    const lead = addLead();

    const result = await startCall({ leadId: lead.id });

    expect(result.ok).toBe(true);
    const attempt = getDb().select().from(callAttempts).get()!;
    expect(attempt.provider).toBe("twilio");
    expect(attempt.providerCallId).toBe("CA123");
    expect(attempt.providerStatus).toBe("connecting");
    expect(attempt.callState).toBe("DIALING");
  });

  it("hands the provider the lead's number", async () => {
    const lead = addLead();
    await startCall({ leadId: lead.id });

    expect(placeCall).toHaveBeenCalledWith(
      expect.objectContaining({ phone: "+14075550142" }),
    );
  });

  it("counts the attempt exactly once, as the device path does", async () => {
    const lead = addLead();
    await startCall({ leadId: lead.id });

    const after = getDb().select().from(leads).where(eq(leads.id, lead.id)).get()!;
    expect(after.attemptCount).toBe(1);
    expect(getDb().select().from(callAttempts).all()).toHaveLength(1);
  });

  it("returns the row including the call id, not the pre-update one", async () => {
    placeCallResult = { ok: true, providerCallId: "CA999", providerStatus: "connecting" };
    const lead = addLead();

    const result = await startCall({ leadId: lead.id });

    expect(result.ok && result.attempt.providerCallId).toBe("CA999");
  });
});

describe("when Twilio cannot take the call", () => {
  it("burns no attempt when the provider is not ready", async () => {
    preflightResult = { ok: false, code: "not_configured", message: "no server" };
    const lead = addLead();

    const result = await startCall({ leadId: lead.id });

    expect(result).toMatchObject({ ok: false, code: "not_configured" });
    expect(getDb().select().from(callAttempts).all()).toHaveLength(0);
    expect(getDb().select().from(leads).where(eq(leads.id, lead.id)).get()!.attemptCount).toBe(0);
    expect(placeCall).not.toHaveBeenCalled();
  });

  it("rolls the attempt back when the token cannot be minted", async () => {
    placeCallResult = { ok: false, code: "not_configured", message: "no token" };
    const lead = addLead();

    const result = await startCall({ leadId: lead.id });

    expect(result).toMatchObject({ ok: false, code: "not_configured", message: "no token" });
    expect(getDb().select().from(callAttempts).all()).toHaveLength(0);
    expect(getDb().select().from(leads).where(eq(leads.id, lead.id)).get()!.attemptCount).toBe(0);
  });

  it("rolls the attempt back when the connect fails", async () => {
    placeCallResult = { ok: false, code: "twilio_connect_failed", message: "connect failed" };
    const lead = addLead();

    await startCall({ leadId: lead.id });

    expect(getDb().select().from(callAttempts).all()).toHaveLength(0);
  });

  it("still refuses a lead that has run out of attempts", async () => {
    const lead = addLead({ attemptCount: 2 });

    const result = await startCall({ leadId: lead.id });

    expect(result.ok).toBe(false);
    expect(placeCall).not.toHaveBeenCalled();
  });
});

describe("call lifecycle updates", () => {
  it("writes ringing and answered through to the attempt", async () => {
    const lead = addLead();
    await startCall({ leadId: lead.id });
    const attemptId = getDb().select().from(callAttempts).get()!.id;

    capturedStatusSink!({ providerStatus: "ringing", providerCallId: "CA555" });
    capturedStatusSink!({ providerStatus: "connected", answeredAt: 1_700_000_000 });

    const attempt = getDb().select().from(callAttempts).where(eq(callAttempts.id, attemptId)).get()!;
    expect(attempt.providerStatus).toBe("connected");
    expect(attempt.providerCallId).toBe("CA555");
    expect(attempt.answeredAt).toBe(1_700_000_000);
  });

  it("keeps a captured call id when a later event reports none", async () => {
    const lead = addLead();
    await startCall({ leadId: lead.id });

    capturedStatusSink!({ providerStatus: "ringing", providerCallId: "CA777" });
    capturedStatusSink!({ providerStatus: "disconnected" });

    expect(getDb().select().from(callAttempts).get()!.providerCallId).toBe("CA777");
  });

  it("records a failure message without closing the attempt", async () => {
    const lead = addLead();
    await startCall({ leadId: lead.id });

    capturedStatusSink!({ providerStatus: "connectFailure", errorMessage: "Call rejected" });

    const attempt = getDb().select().from(callAttempts).get()!;
    expect(attempt.errorMessage).toBe("Call rejected");
    // The user still has to say what happened; a drop is not a disposition.
    expect(attempt.callState).toBe("DIALING");
    expect(attempt.outcome).toBeNull();
  });
});

describe("releasing the audio", () => {
  it("hangs up when an outcome is recorded", async () => {
    const lead = addLead();
    await startCall({ leadId: lead.id });
    const attemptId = getDb().select().from(callAttempts).get()!.id;

    recordDisposition({ attemptId, outcome: "no_answer" });

    expect(endCall).toHaveBeenCalled();
  });

  it("hangs up when the attempt is cancelled", async () => {
    const lead = addLead();
    await startCall({ leadId: lead.id });
    const attemptId = getDb().select().from(callAttempts).get()!.id;

    cancelAttempt(attemptId);

    expect(endCall).toHaveBeenCalled();
  });

  it("hangs up the previous call before redialling", async () => {
    const lead = addLead();
    await startCall({ leadId: lead.id });
    endCall.mockClear();

    await redialCall({ leadId: lead.id });

    expect(endCall).toHaveBeenCalled();
    expect(getDb().select().from(leads).where(eq(leads.id, lead.id)).get()!.attemptCount).toBe(2);
  });
});

describe("what the attempt records when the call ends", () => {
  /** Drive a call to the point where Twilio has reported both ends of it. */
  async function callThatRan(answeredAt: number | null, endedAt: number) {
    const lead = addLead();
    await startCall({ leadId: lead.id });
    if (answeredAt !== null) capturedStatusSink!({ providerStatus: "connected", answeredAt });
    capturedStatusSink!({ providerStatus: "disconnected", endedAt });
    return getDb().select().from(callAttempts).get()!.id;
  }

  it("stores real talk time, not how long the dialer was open", async () => {
    const attemptId = await callThatRan(1_700_000_000, 1_700_000_045);

    // The screen's stopwatch says five minutes; the call lasted 45 seconds.
    recordDisposition({ attemptId, outcome: "interested", durationSeconds: 300 });

    expect(getDb().select().from(callAttempts).get()!.durationSeconds).toBe(45);
  });

  it("records zero seconds for a call that was never answered", async () => {
    const attemptId = await callThatRan(null, 1_700_000_030);

    recordDisposition({ attemptId, outcome: "no_answer", durationSeconds: 300 });

    expect(getDb().select().from(callAttempts).get()!.durationSeconds).toBe(0);
  });

  it("keeps the moment the call ended, not the moment it was dispositioned", async () => {
    const attemptId = await callThatRan(1_700_000_000, 1_700_000_045);

    recordDisposition({ attemptId, outcome: "interested" });

    expect(getDb().select().from(callAttempts).get()!.endedAt).toBe(1_700_000_045);
  });

  it("closes the attempt and applies the outcome as it always did", async () => {
    const attemptId = await callThatRan(1_700_000_000, 1_700_000_045);

    recordDisposition({ attemptId, outcome: "interested" });

    const attempt = getDb().select().from(callAttempts).get()!;
    expect(attempt.callState).toBe("ENDED");
    expect(attempt.outcome).toBe("interested");
  });

  it("falls back to the stopwatch when the provider reported no end", async () => {
    const lead = addLead();
    await startCall({ leadId: lead.id });
    const attemptId = getDb().select().from(callAttempts).get()!.id;

    // No disconnect event ever arrived — the device-dialer situation.
    recordDisposition({ attemptId, outcome: "interested", durationSeconds: 90 });

    expect(getDb().select().from(callAttempts).get()!.durationSeconds).toBe(90);
  });

  it("uses the reported end when reaping an abandoned attempt", async () => {
    const first = addLead();
    await startCall({ leadId: first.id });
    capturedStatusSink!({ providerStatus: "connected", answeredAt: 1_700_000_000 });
    capturedStatusSink!({ providerStatus: "disconnected", endedAt: 1_700_000_020 });

    // Reaping everything except a lead that is not on screen closes this one.
    expect(reapAbandonedAttempts(-1)).toBe(1);

    const attempt = getDb().select().from(callAttempts).get()!;
    expect(attempt.callState).toBe("ENDED");
    expect(attempt.durationSeconds).toBe(20);
    expect(attempt.endedAt).toBe(1_700_000_020);
  });
});
