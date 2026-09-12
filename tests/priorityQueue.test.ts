import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { callAttempts, leadLists, leads, suppressionList } from "@/db/schema";
import {
  assertDialable,
  countReadyNow,
  countRemaining,
  getNextEligibleLead,
  getQueuePreview,
  rankedQueue,
} from "@/lib/dialing/engine";
import { DEFAULT_SETTINGS, updateSettings } from "@/services/settings";

/**
 * One ranked calling queue.
 *
 * Not a commented section and an un-commented section: a single order, with
 * untouched leads sitting wherever their odds put them. These tests work on a
 * list shaped like the real one — a handful of comments per person, most of
 * them meaning nothing, and plenty of leads nobody has touched.
 */

let listId: number;
let tail = 0;

function seed(name: string, fields: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  tail += 1;
  return getDb()
    .insert(leads)
    .values({
      listId,
      fullName: name,
      phonePrimary: `+1407555${String(1000 + tail)}`,
      phonePrimaryRaw: `407555${String(1000 + tail)}`,
      status: "new",
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
      ...fields,
    })
    .returning()
    .get();
}

/** The queue as a list of names, in the order the dialer will work them. */
function queueNames(): string[] {
  return rankedQueue({ listId }).map((entry) => entry.lead.fullName ?? "");
}

beforeEach(() => {
  const db = getDb();
  db.delete(callAttempts).run();
  db.delete(leads).run();
  db.delete(leadLists).run();
  db.delete(suppressionList).run();
  updateSettings({ ...DEFAULT_SETTINGS, shuffleEnabled: false });
  tail = 0;

  const now = Math.floor(Date.now() / 1000);
  listId = db
    .insert(leadLists)
    .values({ name: "Wilmington", createdAt: now, updatedAt: now })
    .returning()
    .get().id;
});

describe("the order the queue works in", () => {
  it("ranks on the odds of a live conversation, not on having a comment", () => {
    seed("Mailbox full", { notes: "VM FULL" });
    seed("Untouched", {});
    seed("Busy", { notes: "BUSY" });
    seed("Left a message", { notes: "VM LEFT" });
    seed("Rings through", { notes: "RINGS THRU" });

    expect(queueNames()).toEqual([
      "Busy",
      "Rings through",
      "Untouched",
      "Left a message",
      "Mailbox full",
    ]);
  });

  it("mixes untouched leads through the queue instead of banking them", () => {
    seed("Fresh A", {});
    seed("Busy", { notes: "fast bz" });
    seed("Fresh B", {});
    seed("Mailbox", { notes: "vm full" });
    seed("Fresh C", {});
    seed("Rings", { notes: "rings thru nml" });

    const order = queueNames();
    const untouched = [0, 1, 2].map((i) => order.indexOf(`Fresh ${"ABC"[i]}`));

    // Commented leads sit both above and below the untouched ones, which is
    // the whole point: a comment is evidence, not a queue jump.
    expect(Math.min(...untouched)).toBeGreaterThan(order.indexOf("Busy"));
    expect(Math.min(...untouched)).toBeGreaterThan(order.indexOf("Rings"));
    expect(Math.max(...untouched)).toBeLessThan(order.indexOf("Mailbox"));
  });

  it("reads notes nobody can explain as neutral, alongside the untouched", () => {
    seed("Untouched", {});
    seed("Unexplained", { notes: "Margaruite" });
    seed("Question marks", { notes: "??" });
    seed("Busy", { notes: "BUSY" });

    const order = queueNames();
    expect(order[0]).toBe("Busy");
    // The three neutral leads keep the list's own order rather than being
    // sorted by a meaning that was never established.
    expect(order.slice(1)).toEqual(["Untouched", "Unexplained", "Question marks"]);
  });

  it("still drains every first attempt before any second", () => {
    seed("Busy but already tried", { notes: "BUSY", attemptCount: 1, lastOutcome: "no_answer" });
    seed("Mailbox, never tried", { notes: "VM FULL" });

    // The queue's standing promise outranks the ranking: priority orders leads
    // within a pass, never across passes.
    expect(queueNames()).toEqual(["Mailbox, never tried", "Busy but already tried"]);
  });

  it("hands the same order to the dialer and to the up-next preview", () => {
    seed("Mailbox", { notes: "VM FULL" });
    seed("Untouched", {});
    seed("Busy", { notes: "BUSY" });

    expect(getNextEligibleLead({ listId })?.fullName).toBe("Busy");
    expect(getQueuePreview(listId).map((lead) => lead.fullName)).toEqual(queueNames());
  });
});

describe("leads somebody has closed out", () => {
  it("keeps an appointment out of the queue completely", () => {
    const booked = seed("Booked", { notes: "appt" });
    seed("Untouched", {});

    expect(queueNames()).toEqual(["Untouched"]);
    expect(getQueuePreview(listId).map((lead) => lead.id)).not.toContain(booked.id);
    // Not even when it is the only lead the queue could offer.
    expect(getNextEligibleLead({ listId, excludeLeadId: null })?.fullName).toBe("Untouched");
  });

  it("refuses to dial one by hand, not just to queue it", () => {
    const booked = seed("Booked", { notes: "appt" });

    const check = assertDialable(booked.id);
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.reason).toBe("comment_excluded");
      expect(check.message).toContain("appt");
    }
  });

  it("keeps out do-not-call, not-interested, bad numbers and dead lines", () => {
    seed("Do not call", { notes: "DO NT CALL" });
    seed("Not interested", { notes: "NI via AI" });
    seed("Bad number", { notes: "bad #" });
    seed("Out of service", { notes: "NT IN SVC" });
    seed("Disconnected", { notes: "DISC" });
    seed("Untouched", {});

    expect(queueNames()).toEqual(["Untouched"]);
  });

  it("leaves them out of the counts too, so the dialer does not promise them", () => {
    seed("Booked", { notes: "appointment" });
    seed("Not interested", { notes: "NT INTERESTED" });
    seed("Untouched", {});

    // A list whose remaining leads are all closed out has one lead left, not
    // three — the alternative sends the user hunting for leads that will never
    // be offered.
    expect(countReadyNow(listId)).toBe(1);
    expect(countRemaining(listId)).toBe(1);
  });

  it("excludes on the colleague columns as readily as the comments column", () => {
    seed("Booked by a teammate", { coworkerNotes: JSON.stringify({ AR: "appt" }) });
    seed("Untouched", {});

    expect(queueNames()).toEqual(["Untouched"]);
  });
});

describe("asking for only the top of the queue", () => {
  /**
   * The preview does not read every lead — uncommented leads all score alike,
   * so only the first few of them can reach the top. That shortcut has to give
   * the same answer as ranking the whole list, which is what this compares.
   */
  beforeEach(() => {
    for (let i = 0; i < 30; i += 1) {
      const note = ["BUSY", null, "vm full", null, "rings thru", null, "na", "appt"][i % 8];
      seed(`Lead ${String(i).padStart(2, "0")}`, {
        notes: note,
        // Some carry an alternate number, which is worth a little.
        phoneSecondary: i % 3 === 0 ? `+1407555${9000 + i}` : null,
      });
    }
  });

  it("matches the full ranking, however many are asked for", () => {
    const everyone = queueNames();

    for (const limit of [1, 3, 5, 12]) {
      expect(
        getQueuePreview(listId, limit).map((lead) => lead.fullName),
        `limit ${limit}`,
      ).toEqual(everyone.slice(0, limit));
    }
  });

  it("picks the same lead to dial as the full ranking would", () => {
    expect(getNextEligibleLead({ listId })?.fullName).toBe(queueNames()[0]);

    // And with the lead on screen held back, the one after it.
    const [first, second] = queueNames();
    const firstId = rankedQueue({ listId })[0].lead.id;
    expect(getNextEligibleLead({ listId, excludeLeadId: firstId })?.fullName).toBe(second);
    expect(first).not.toBe(second);
  });
});

describe("what the queue reports about each lead", () => {
  it("carries the score, tier, outcome, attempts and reason", () => {
    seed("Busy", { notes: "BUSY", attemptCount: 1, lastOutcome: "busy" });

    const [entry] = rankedQueue({ listId });
    expect(entry.priority.tier).toBe("highest");
    expect(entry.priority.score).toBeGreaterThan(50);
    expect(entry.priority.currentOutcome).toEqual({ label: "Busy", source: "call" });
    expect(entry.priority.attempts).toBe(1);
    expect(entry.priority.reason).toContain("engaged");
  });
});
