import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { leadLists, leads, suppressionList, callAttempts } from "@/db/schema";
import { assertDialable, countReadyNow, countRemaining, getNextEligibleLead } from "@/lib/dialing/engine";
import { recordDisposition } from "@/services/calls";
import { DEFAULT_SETTINGS, updateSettings } from "@/services/settings";
import { suppressPhone } from "@/services/suppression";

const NOW = () => Math.floor(Date.now() / 1000);

let listId: number;

function seedLead(overrides: Record<string, unknown> = {}) {
  const now = NOW();
  return getDb()
    .insert(leads)
    .values({
      listId,
      fullName: "Test Lead",
      phonePrimary: "+14075551212",
      phonePrimaryRaw: "(407) 555-1212",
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
  db.delete(suppressionList).run();
  updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2 });

  const now = NOW();
  listId = db
    .insert(leadLists)
    .values({ name: "Test List", createdAt: now, updatedAt: now })
    .returning()
    .get().id;
});

describe("queue engine — who gets called next", () => {
  it("returns an untouched lead", () => {
    const lead = seedLead();
    expect(getNextEligibleLead({ listId })?.id).toBe(lead.id);
  });

  it("skips a lead with no valid phone number", () => {
    seedLead({ phonePrimary: null, phonePrimaryRaw: "not a number" });
    expect(getNextEligibleLead({ listId })).toBeNull();
  });

  it("skips a DNC lead", () => {
    seedLead({ isDnc: true });
    expect(getNextEligibleLead({ listId })).toBeNull();
  });

  it("skips an archived lead", () => {
    seedLead({ isArchived: true });
    expect(getNextEligibleLead({ listId })).toBeNull();
  });

  it("skips a lead whose number is on the suppression list", () => {
    seedLead({ phonePrimary: "+14075559999" });
    suppressPhone("+14075559999", "test");
    expect(getNextEligibleLead({ listId })).toBeNull();
  });

  it("skips a lead that has used both attempts", () => {
    seedLead({ attemptCount: 2, status: "attempted", lastOutcome: "no_answer" });
    expect(getNextEligibleLead({ listId })).toBeNull();
  });

  it("skips a lead whose retry is still in the future", () => {
    seedLead({ attemptCount: 1, status: "attempted", lastOutcome: "no_answer", nextAttemptAt: NOW() + 600 });
    expect(getNextEligibleLead({ listId })).toBeNull();
  });

  it("returns a lead whose retry window has opened", () => {
    const lead = seedLead({
      attemptCount: 1,
      status: "attempted",
      lastOutcome: "no_answer",
      nextAttemptAt: NOW() - 10,
    });
    expect(getNextEligibleLead({ listId })?.id).toBe(lead.id);
  });

  it.each(["answered", "interested", "sale", "not_interested", "wrong_number"])(
    "skips a lead already resolved as %s",
    (status) => {
      seedLead({ attemptCount: 1, status });
      expect(getNextEligibleLead({ listId })).toBeNull();
    },
  );

  it("works through every first attempt before starting second attempts", () => {
    const john = seedLead({ fullName: "John", phonePrimary: "+14075550001", attemptCount: 1, status: "attempted", lastOutcome: "no_answer", nextAttemptAt: NOW() - 1 });
    const sarah = seedLead({ fullName: "Sarah", phonePrimary: "+14075550002" });
    const mike = seedLead({ fullName: "Mike", phonePrimary: "+14075550003" });

    // John already has one attempt, so the untouched leads come first.
    const first = getNextEligibleLead({ listId });
    expect([sarah.id, mike.id]).toContain(first?.id);
    expect(first?.id).not.toBe(john.id);
  });

  it("does not hand back the lead that was just dialed", () => {
    const first = seedLead({ fullName: "A", phonePrimary: "+14075550001" });
    seedLead({ fullName: "B", phonePrimary: "+14075550002" });
    expect(getNextEligibleLead({ listId, excludeLeadId: first.id })?.id).not.toBe(first.id);
  });

  it("still returns the excluded lead when nobody else is left", () => {
    const only = seedLead();
    expect(getNextEligibleLead({ listId, excludeLeadId: only.id })?.id).toBe(only.id);
  });
});

describe("assertDialable — the gate immediately before dialing", () => {
  it("allows a fresh lead and hands back the E.164 number", () => {
    const lead = seedLead();
    const check = assertDialable(lead.id);
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.phone).toBe("+14075551212");
  });

  it("refuses a lead at the attempt limit", () => {
    const lead = seedLead({ attemptCount: 2 });
    const check = assertDialable(lead.id);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toBe("max_attempts");
  });

  it("refuses a suppressed number even when the lead row looks callable", () => {
    const lead = seedLead({ phonePrimary: "+14075558888" });
    getDb()
      .insert(suppressionList)
      .values({ phoneNumber: "+14075558888", reason: "test", createdAt: NOW() })
      .run();

    const check = assertDialable(lead.id);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toBe("suppressed");
  });

  it("refuses a DNC lead", () => {
    const lead = seedLead({ isDnc: true });
    const check = assertDialable(lead.id);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toBe("dnc");
  });

  it("refuses a lead with no dialable number", () => {
    const lead = seedLead({ phonePrimary: null });
    const check = assertDialable(lead.id);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toBe("invalid_phone");
  });

  it("refuses a lead that no longer exists", () => {
    const check = assertDialable(999_999);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toBe("not_found");
  });
});

describe("full attempt lifecycle", () => {
  function attemptFor(leadId: number, attemptNumber: number) {
    const now = NOW();
    return getDb()
      .insert(callAttempts)
      .values({
        leadId,
        listId,
        attemptNumber,
        provider: "mock",
        phoneNumber: "+14075551212",
        callState: "COMPLETED",
        startedAt: now,
        endedAt: now,
        createdAt: now,
      })
      .returning()
      .get();
  }

  it("no answer twice removes the lead from the queue for good", () => {
    const lead = seedLead();

    // Attempt 1 — no answer.
    getDb().update(leads).set({ attemptCount: 1 }).where(eq(leads.id, lead.id)).run();
    recordDisposition({ attemptId: attemptFor(lead.id, 1).id, outcome: "no_answer" });

    let refreshed = getDb().select().from(leads).where(eq(leads.id, lead.id)).get()!;
    expect(refreshed.status).toBe("attempted");
    // A lead is now worked to exhaustion before the queue moves on, so the
    // second attempt is available at once rather than after the retry delay.
    // The attempt budget, not the delay, is what protects the lead.
    expect(refreshed.nextAttemptAt).toBeLessThanOrEqual(NOW());

    // Attempt 2 — no answer again.
    getDb().update(leads).set({ attemptCount: 2 }).where(eq(leads.id, lead.id)).run();
    recordDisposition({ attemptId: attemptFor(lead.id, 2).id, outcome: "no_answer" });

    refreshed = getDb().select().from(leads).where(eq(leads.id, lead.id)).get()!;
    expect(refreshed.status).toBe("max_attempts");
    expect(refreshed.nextAttemptAt).toBeNull();
    expect(getNextEligibleLead({ listId })).toBeNull();
  });

  it("a bad number drops out of the queue on the first attempt", () => {
    const lead = seedLead();
    getDb().update(leads).set({ attemptCount: 1 }).where(eq(leads.id, lead.id)).run();
    recordDisposition({ attemptId: attemptFor(lead.id, 1).id, outcome: "bad_number" });

    const refreshed = getDb().select().from(leads).where(eq(leads.id, lead.id)).get()!;
    expect(refreshed.status).toBe("bad_number");
    // There is nothing to call back, so no retry may be scheduled even though
    // the lead still has an attempt left in its budget.
    expect(refreshed.nextAttemptAt).toBeNull();
    expect(getNextEligibleLead({ listId })).toBeNull();
    expect(countRemaining(listId)).toBe(0);
  });

  it("a bad number is not added to the global suppression list", () => {
    const lead = seedLead();
    getDb().update(leads).set({ attemptCount: 1 }).where(eq(leads.id, lead.id)).run();
    recordDisposition({ attemptId: attemptFor(lead.id, 1).id, outcome: "bad_number" });

    // Suppression is reserved for Do Not Call; an unusable number is a data
    // problem, not a legal one, and must not block the number forever.
    const refreshed = getDb().select().from(leads).where(eq(leads.id, lead.id)).get()!;
    expect(refreshed.isDnc).toBeFalsy();
    expect(getDb().select().from(suppressionList).all()).toHaveLength(0);
  });

  it("answering on attempt 1 stops any further automatic calls", () => {
    const lead = seedLead();
    getDb().update(leads).set({ attemptCount: 1 }).where(eq(leads.id, lead.id)).run();
    recordDisposition({ attemptId: attemptFor(lead.id, 1).id, outcome: "answered" });

    expect(getNextEligibleLead({ listId })).toBeNull();
    expect(countRemaining(listId)).toBe(0);
  });

  it("marking Do Not Call suppresses the number globally", () => {
    const lead = seedLead({ phonePrimary: "+14075557777" });
    getDb().update(leads).set({ attemptCount: 1 }).where(eq(leads.id, lead.id)).run();
    recordDisposition({ attemptId: attemptFor(lead.id, 1).id, outcome: "dnc" });

    const refreshed = getDb().select().from(leads).where(eq(leads.id, lead.id)).get()!;
    expect(refreshed.isDnc).toBe(true);
    expect(refreshed.status).toBe("dnc");

    const suppressed = getDb().select().from(suppressionList).all();
    expect(suppressed.map((s) => s.phoneNumber)).toContain("+14075557777");
  });

  it("keeps every attempt in the history rather than overwriting", () => {
    const lead = seedLead();
    attemptFor(lead.id, 1);
    attemptFor(lead.id, 2);
    const history = getDb().select().from(callAttempts).all();
    expect(history).toHaveLength(2);
    expect(history.map((a) => a.attemptNumber).sort()).toEqual([1, 2]);
  });

  it("counts remaining and ready-now separately while a retry is pending", () => {
    seedLead({ attemptCount: 1, status: "attempted", lastOutcome: "no_answer", nextAttemptAt: NOW() + 3600 });
    expect(countRemaining(listId)).toBe(1);
    expect(countReadyNow(listId)).toBe(0);
  });
});
