import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { callAttempts, leadLists, leads } from "@/db/schema";
import type { CallProvider } from "@/lib/calling";

/**
 * The dialer's End button. A call handed to the phone app (Expo Go, or the
 * "Phone dialer" setting) never reports its own end, so hanging up has to
 * stamp it, or the timer runs forever and the call never reads as over.
 */

const endCall = vi.fn(async () => undefined);
vi.mock("@/lib/calling", () => ({
  getCallProvider: (): CallProvider => ({
    name: "device",
    preflight: async () => ({ ok: true }),
    placeCall: async () => ({ ok: true }),
    endCall,
  }),
}));

const { endAttemptUnrecorded, hangUpAttempt, getAttempt } = await import("@/services/calls");

const NOW = () => Math.floor(Date.now() / 1000);
let attemptId: number;

function openAttempt(overrides: Record<string, unknown> = {}) {
  const db = getDb();
  const now = NOW();
  const listId = db.insert(leadLists).values({ name: "L", createdAt: now, updatedAt: now }).returning().get().id;
  const lead = db
    .insert(leads)
    .values({ listId, fullName: "Lead", phonePrimary: "+14075550001", status: "attempted", attemptCount: 1, createdAt: now, updatedAt: now })
    .returning()
    .get();
  return db
    .insert(callAttempts)
    .values({
      leadId: lead.id,
      listId,
      attemptNumber: 1,
      provider: "device",
      phoneNumber: "+14075550001",
      callState: "DIALING",
      startedAt: now - 30,
      createdAt: now - 30,
      ...overrides,
    })
    .returning()
    .get().id;
}

beforeEach(() => {
  const db = getDb();
  db.delete(callAttempts).run();
  db.delete(leads).run();
  db.delete(leadLists).run();
  endCall.mockClear();
  attemptId = openAttempt();
});

describe("hangUpAttempt", () => {
  it("ends the call and stamps the end time, which is what stops the timer", () => {
    expect(hangUpAttempt(attemptId)).toBe(true);
    expect(endCall).toHaveBeenCalledTimes(1);

    const attempt = getAttempt(attemptId)!;
    expect(attempt.endedAt).not.toBeNull();
    expect(Math.abs(attempt.endedAt! - NOW())).toBeLessThanOrEqual(1);
  });

  it("leaves the attempt open for the outcome", () => {
    hangUpAttempt(attemptId);
    const attempt = getAttempt(attemptId)!;
    expect(attempt.outcome).toBeNull();
    expect(attempt.callState).toBe("DIALING");
  });

  it("never overwrites an end time the provider already reported", () => {
    const reported = NOW() - 5;
    getDb().update(callAttempts).set({ endedAt: reported }).where(eq(callAttempts.id, attemptId)).run();

    expect(hangUpAttempt(attemptId)).toBe(false);
    expect(getAttempt(attemptId)!.endedAt).toBe(reported);
    expect(endCall).toHaveBeenCalledTimes(1); // still hangs up
  });
});

describe("endAttemptUnrecorded (Stop session with a call open)", () => {
  it("keeps the call on the record, ended and counted, with no outcome", async () => {
    const { listOutcomeBreakdown } = await import("@/services/lists");
    const attempt = getAttempt(attemptId)!;

    expect(endAttemptUnrecorded(attemptId)).toBe(true);

    const closed = getAttempt(attemptId)!;
    expect(closed).not.toBeNull(); // not deleted, as cancelAttempt would
    expect(closed.callState).toBe("ENDED");
    expect(closed.outcome).toBeNull();
    expect(closed.durationSeconds).toBeGreaterThanOrEqual(30);
    expect(listOutcomeBreakdown(attempt.listId).appCalls).toBe(1);
  });

  it("leaves a call that already has an outcome alone", () => {
    getDb().update(callAttempts).set({ outcome: "no_answer", callState: "COMPLETED" }).where(eq(callAttempts.id, attemptId)).run();
    expect(endAttemptUnrecorded(attemptId)).toBe(false);
    expect(getAttempt(attemptId)!.callState).toBe("COMPLETED");
  });
});
