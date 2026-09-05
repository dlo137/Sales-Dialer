import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { nextLineForLead, planNextAction } from "@/lib/dialing/rules";
import { getDb } from "@/db";
import { callAttempts, leadLists, leads } from "@/db/schema";
import { nextLineFor, recordDisposition, startCall } from "@/services/calls";
import { DEFAULT_SETTINGS, updateSettings } from "@/services/settings";

/**
 * Working a lead to exhaustion.
 *
 * Main number up to the attempt limit, then the alternate once, then the next
 * person. A lead that was actually reached leaves immediately, however much
 * budget is left.
 */

describe("planNextAction", () => {
  const base = { primaryAttempts: 1, secondaryAttempts: 0, hasSecondary: true, maxAttempts: 2 };

  it("keeps dialing the main number until the limit", () => {
    expect(planNextAction({ ...base, outcome: "no_answer" })).toMatchObject({
      kind: "retry",
      line: "primary",
    });
  });

  it("moves to the alternate once the main number is spent", () => {
    expect(
      planNextAction({ ...base, outcome: "no_answer", primaryAttempts: 2 }),
    ).toMatchObject({ kind: "retry", line: "secondary" });
  });

  it("moves on once both numbers are tried", () => {
    expect(
      planNextAction({ ...base, outcome: "no_answer", primaryAttempts: 2, secondaryAttempts: 1 }),
    ).toMatchObject({ kind: "next_lead" });
  });

  it("moves on when there is no alternate to try", () => {
    expect(
      planNextAction({ ...base, outcome: "no_answer", primaryAttempts: 2, hasSecondary: false }),
    ).toMatchObject({ kind: "next_lead" });
  });

  it("leaves a reached lead immediately, however much budget remains", () => {
    for (const outcome of ["answered", "interested", "not_interested", "sale", "dnc"] as const) {
      expect(planNextAction({ ...base, outcome, primaryAttempts: 0 })).toMatchObject({
        kind: "next_lead",
      });
    }
  });

  it("never offers the alternate twice", () => {
    expect(
      planNextAction({ ...base, outcome: "busy", primaryAttempts: 2, secondaryAttempts: 1 }),
    ).toMatchObject({ kind: "next_lead" });
  });
});

describe("a full no-answer cycle on one lead", () => {
  const NOW = () => Math.floor(Date.now() / 1000);
  let listId: number;
  let leadId: number;

  beforeEach(() => {
    const db = getDb();
    db.delete(callAttempts).run();
    db.delete(leads).run();
    db.delete(leadLists).run();
    updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2, retryDelay: 900 });

    const now = NOW();
    listId = db
      .insert(leadLists)
      .values({ name: "Auto", createdAt: now, updatedAt: now })
      .returning()
      .get().id;
    leadId = db
      .insert(leads)
      .values({
        listId,
        fullName: "Ana",
        phonePrimary: "+14075550001",
        phonePrimaryRaw: "4075550001",
        phoneSecondary: "+14075559999",
        phoneSecondaryRaw: "4075559999",
        status: "new",
        attemptCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get().id;
  });

  /** Place a call and immediately report no answer. */
  async function callAndMiss(line: "primary" | "secondary") {
    const started = await startCall({ leadId, line });
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error("call did not start");
    return recordDisposition({ attemptId: started.attempt.id, outcome: "no_answer" });
  }

  it("dials the main number twice, then the alternate, then moves on", async () => {
    const first = await callAndMiss("primary");
    expect(first?.next).toMatchObject({ kind: "retry", line: "primary" });

    const second = await callAndMiss("primary");
    expect(second?.next).toMatchObject({ kind: "retry", line: "secondary" });

    const third = await callAndMiss("secondary");
    expect(third?.next).toMatchObject({ kind: "next_lead" });
  });

  it("stays callable between attempts rather than waiting out the retry delay", async () => {
    await callAndMiss("primary");

    // The retry delay spaces out a later pass; it must not block the second
    // attempt the flow has just asked for.
    const lead = getDb().select().from(leads).where(eq(leads.id, leadId)).get()!;
    expect(lead.nextAttemptAt).toBeLessThanOrEqual(NOW());
    expect(lead.status).toBe("attempted");
  });

  it("records every attempt against the right number", async () => {
    await callAndMiss("primary");
    await callAndMiss("primary");
    await callAndMiss("secondary");

    const numbers = getDb()
      .select({ n: callAttempts.phoneNumber })
      .from(callAttempts)
      .all()
      .map((r) => r.n);

    expect(numbers).toEqual(["+14075550001", "+14075550001", "+14075559999"]);
  });

  it("stops the lead once both numbers are spent", async () => {
    await callAndMiss("primary");
    await callAndMiss("primary");
    await callAndMiss("secondary");

    const lead = getDb().select().from(leads).where(eq(leads.id, leadId)).get()!;
    expect(lead.status).toBe("max_attempts");

    const again = await startCall({ leadId });
    expect(again.ok).toBe(false);
  });
});

describe("nextLineForLead", () => {
  it("uses the main number until its attempts are spent", () => {
    expect(
      nextLineForLead({ primaryAttempts: 0, secondaryAttempts: 0, hasSecondary: true, maxAttempts: 2 }),
    ).toBe("primary");
    expect(
      nextLineForLead({ primaryAttempts: 1, secondaryAttempts: 0, hasSecondary: true, maxAttempts: 2 }),
    ).toBe("primary");
  });

  it("switches to the alternate once the main number is spent", () => {
    expect(
      nextLineForLead({ primaryAttempts: 2, secondaryAttempts: 0, hasSecondary: true, maxAttempts: 2 }),
    ).toBe("secondary");
  });

  it("reports nothing left when both numbers are spent", () => {
    expect(
      nextLineForLead({ primaryAttempts: 2, secondaryAttempts: 1, hasSecondary: true, maxAttempts: 2 }),
    ).toBeNull();
    expect(
      nextLineForLead({ primaryAttempts: 2, secondaryAttempts: 0, hasSecondary: false, maxAttempts: 2 }),
    ).toBeNull();
  });
});

describe("calling from outside the dialer", () => {
  const NOW = () => Math.floor(Date.now() / 1000);
  let listId: number;
  let leadId: number;

  beforeEach(() => {
    const db = getDb();
    db.delete(callAttempts).run();
    db.delete(leads).run();
    db.delete(leadLists).run();
    updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2 });

    const now = NOW();
    listId = db.insert(leadLists).values({ name: "X", createdAt: now, updatedAt: now }).returning().get().id;
    leadId = db
      .insert(leads)
      .values({
        listId,
        fullName: "Ana",
        phonePrimary: "+14075550001",
        phonePrimaryRaw: "4075550001",
        phoneSecondary: "+14075559999",
        phoneSecondaryRaw: "4075559999",
        status: "new",
        attemptCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get().id;
  });

  it("picks the same number the dialer would", async () => {
    // Fresh lead: the main number.
    expect(nextLineFor(leadId)).toBe("primary");

    const first = await startCall({ leadId, line: "primary" });
    if (!first.ok) throw new Error("no call");
    recordDisposition({ attemptId: first.attempt.id, outcome: "no_answer" });
    expect(nextLineFor(leadId)).toBe("primary");

    const second = await startCall({ leadId, line: "primary" });
    if (!second.ok) throw new Error("no call");
    recordDisposition({ attemptId: second.attempt.id, outcome: "no_answer" });

    // Main number spent, so opening this lead anywhere now offers the alternate
    // rather than a third attempt on the same number.
    expect(nextLineFor(leadId)).toBe("secondary");
  });

  it("reports nothing left once both numbers are tried", async () => {
    for (const line of ["primary", "primary", "secondary"] as const) {
      const started = await startCall({ leadId, line });
      if (!started.ok) throw new Error(`could not call ${line}`);
      recordDisposition({ attemptId: started.attempt.id, outcome: "no_answer" });
    }
    expect(nextLineFor(leadId)).toBeNull();
  });
});
