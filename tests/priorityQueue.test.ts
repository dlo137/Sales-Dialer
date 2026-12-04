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
import { invalidatePickupModel, pickupModel } from "@/lib/dialing/history";
import { explorationPick, type PickupState } from "@/lib/dialing/model";
import { DEFAULT_SETTINGS, updateSettings } from "@/services/settings";

/**
 * One ranked calling queue.
 *
 * Ordered on the estimated chance the next call is picked up, within each
 * attempt pass. These tests work on a list shaped like the real one — a
 * handful of comments per person, and plenty of leads nobody has touched.
 * Exploration is off unless a test is about it, so the order is the
 * estimate's order.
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

/** A finished call somewhere else, to move the model's clock on by one. */
function tickClock() {
  const now = Math.floor(Date.now() / 1000);
  const other = getDb().insert(leadLists).values({ name: "clock", createdAt: now, updatedAt: now }).returning().get();
  const lead = getDb()
    .insert(leads)
    .values({ listId: other.id, fullName: "clock", phonePrimary: "+14075559999", status: "attempted", createdAt: now, updatedAt: now })
    .returning()
    .get();
  getDb()
    .insert(callAttempts)
    .values({ leadId: lead.id, listId: other.id, attemptNumber: 1, phoneNumber: "+14075559999", callState: "ENDED", createdAt: now })
    .run();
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
  updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2, shuffleEnabled: false, explorationEnabled: false });
  invalidatePickupModel();
  tail = 0;

  const now = Math.floor(Date.now() / 1000);
  listId = db
    .insert(leadLists)
    .values({ name: "Wilmington", createdAt: now, updatedAt: now })
    .returning()
    .get().id;
});

describe("the order the queue works in", () => {
  it("ranks on the estimated pickup chance, busy last", () => {
    seed("Mailbox full", { notes: "VM FULL" });
    seed("Untouched", {});
    seed("Busy", { notes: "BUSY" });
    seed("Left a message", { notes: "VM LEFT" });
    seed("Rings through", { notes: "RINGS THRU" });

    expect(queueNames()).toEqual([
      "Mailbox full",
      "Left a message",
      "Rings through",
      "Untouched",
      "Busy",
    ]);
  });

  it("places untouched leads between the groups the data ranks above and below them", () => {
    seed("Fresh A", {});
    seed("Busy", { notes: "fast bz" });
    seed("Fresh B", {});
    seed("Mailbox", { notes: "vm full" });
    seed("Fresh C", {});
    seed("No answer", { notes: "na" });

    const order = queueNames();
    const untouched = ["Fresh A", "Fresh B", "Fresh C"].map((name) => order.indexOf(name));

    expect(Math.min(...untouched)).toBeGreaterThan(order.indexOf("Mailbox"));
    expect(Math.min(...untouched)).toBeGreaterThan(order.indexOf("No answer"));
    expect(Math.max(...untouched)).toBeLessThan(order.indexOf("Busy"));
  });

  it("reads notes nobody can explain as untouched, in the list's own order", () => {
    seed("Untouched", {});
    seed("Unexplained", { notes: "Margaruite" });
    seed("Question marks", { notes: "??" });
    seed("Busy", { notes: "BUSY" });

    expect(queueNames()).toEqual(["Untouched", "Unexplained", "Question marks", "Busy"]);
  });

  it("still drains every first attempt before any second", () => {
    seed("Voicemail but already tried", { notes: "VM FULL", attemptCount: 1, lastOutcome: "no_answer" });
    seed("Busy, never tried", { notes: "BUSY" });

    // The queue's standing promise outranks the estimate: it orders leads
    // within a pass, never across passes.
    expect(queueNames()).toEqual(["Busy, never tried", "Voicemail but already tried"]);
  });

  it("hands the same order to the dialer and to the up-next preview", () => {
    seed("Busy", { notes: "BUSY" });
    seed("Untouched", {});
    seed("Mailbox", { notes: "VM FULL" });

    expect(getNextEligibleLead({ listId })?.fullName).toBe("Mailbox");
    expect(getQueuePreview(listId).map((lead) => lead.fullName)).toEqual(queueNames());
  });

  it("orders a later pass on our own last outcomes", () => {
    seed("Busy first by id", { attemptCount: 1, status: "attempted", lastOutcome: "busy" });
    seed("Other", { attemptCount: 1, status: "attempted", lastOutcome: "other" });
    seed("No answer", { attemptCount: 1, status: "attempted", lastOutcome: "no_answer" });
    seed("Voicemail last by id", { attemptCount: 1, status: "attempted", lastOutcome: "voicemail" });

    expect(queueNames()).toEqual(["Voicemail last by id", "No answer", "Other", "Busy first by id"]);
  });

  it("offers the best lead of a later pass, not the lowest id", () => {
    // Uncommented leads used to be read as all alike, so only the first by id
    // was fetched for the top of the queue — and the dialer offered a lead
    // whose last call was busy ahead of one that reached voicemail.
    seed("Busy first by id", { attemptCount: 1, status: "attempted", lastOutcome: "busy" });
    seed("Voicemail last by id", { attemptCount: 1, status: "attempted", lastOutcome: "voicemail" });

    expect(getNextEligibleLead({ listId })?.fullName).toBe("Voicemail last by id");
    expect(getQueuePreview(listId, 1).map((lead) => lead.fullName)).toEqual(["Voicemail last by id"]);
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
    seed("Not in service, team shorthand", { coworkerNotes: JSON.stringify({ BH: "nis" }) });
    seed("Booked by a teammate", { coworkerNotes: JSON.stringify({ DW: "booked" }) });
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
   * The preview does not read every lead — leads with no comment and no
   * outcome of ours all share one estimate, so only the first few of them can
   * reach the top. That shortcut has to give the same answer as ranking the
   * whole list, which is what this compares, with and without shuffle and
   * exploration.
   */
  beforeEach(() => {
    for (let i = 0; i < 30; i += 1) {
      const note = ["BUSY", null, "vm full", null, "rings thru", null, "na", "appt"][i % 8];
      const called = i % 5 === 0;
      seed(`Lead ${String(i).padStart(2, "0")}`, {
        notes: note,
        attemptCount: called ? 1 : 0,
        status: called ? "attempted" : "new",
        lastOutcome: called ? ["voicemail", "busy", "no_answer", "other"][i % 4] : null,
      });
    }
  });

  const settings = {
    plain: { shuffleEnabled: false, explorationEnabled: false },
    shuffled: { shuffleEnabled: true, explorationEnabled: false },
    exploring: { shuffleEnabled: false, explorationEnabled: true },
    both: { shuffleEnabled: true, explorationEnabled: true },
  };

  for (const [label, flags] of Object.entries(settings)) {
    it(`matches the full ranking, however many are asked for (${label})`, () => {
      updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2, ...flags });
      for (let clock = 0; clock < 6; clock += 1) {
        const everyone = queueNames();
        for (const limit of [1, 3, 5, 12]) {
          expect(
            getQueuePreview(listId, limit).map((lead) => lead.fullName),
            `clock ${clock}, limit ${limit}`,
          ).toEqual(everyone.slice(0, limit));
        }
        expect(getNextEligibleLead({ listId })?.fullName, `clock ${clock}`).toBe(everyone[0]);
        tickClock();
      }
    });
  }

  it("picks the same lead to dial as the full ranking would, with the lead on screen held back", () => {
    const [first, second] = queueNames();
    const firstId = rankedQueue({ listId })[0].lead.id;
    expect(getNextEligibleLead({ listId, excludeLeadId: firstId })?.fullName).toBe(second);
    expect(first).not.toBe(second);
  });
});

describe("shuffle mode", () => {
  beforeEach(() => {
    updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2, shuffleEnabled: true, explorationEnabled: false });
    for (let i = 0; i < 30; i += 1) seed(`Fresh ${String(i).padStart(2, "0")}`);
    seed("Mailbox", { notes: "vm left" });
  });

  it("holds still between calls", () => {
    expect(queueNames()).toEqual(queueNames());
    expect(getNextEligibleLead({ listId })?.fullName).toBe(queueNames()[0]);
  });

  it("still ranks on the estimate first, and only shuffles leads it cannot tell apart", () => {
    expect(queueNames()[0]).toBe("Mailbox");
  });

  it("offers a different lead after each call, spread across the ties", () => {
    // Without the mailbox, which the estimate puts first whatever the shuffle.
    getDb().delete(leads).run();
    for (let i = 0; i < 30; i += 1) seed(`Fresh ${String(i).padStart(2, "0")}`);

    const picks = new Set<string>();
    for (let call = 0; call < 40; call += 1) {
      picks.add(getNextEligibleLead({ listId })!.fullName!);
      tickClock();
    }
    // Shuffle used to change nothing about the next lead: 200 of 200 picks
    // landed on the same one.
    expect(picks.size).toBeGreaterThan(15);
  });
});

describe("exploration", () => {
  beforeEach(() => {
    updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2, explorationEnabled: true });
    seed("No answer", { notes: "na" });
    seed("Mailbox", { notes: "vm left" });
    seed("Untouched", {});
  });

  /** Advance the clock until the pick is (or is not) an exploration pick. */
  function clockWhere(explore: boolean): { chosen: PickupState; best: PickupState } {
    for (let i = 0; i < 100; i += 1) {
      const pick = explorationPick(pickupModel(), ["no_answer", "voicemail", "fresh"])!;
      if ((pick.chosen !== pick.best) === explore) return pick;
      tickClock();
    }
    throw new Error("no such clock in 100 calls");
  }

  it("usually takes the best group", () => {
    clockWhere(false);
    const [head] = rankedQueue({ listId });

    expect(head.lead.fullName).toBe("Mailbox");
    expect(head.priority.exploration).toBeUndefined();
  });

  it("sometimes moves another group's best lead to the front, and says why", () => {
    const pick = clockWhere(true);
    const queue = rankedQueue({ listId });
    const expected = pick.chosen === "no_answer" ? "No answer" : "Untouched";

    expect(queue[0].lead.fullName).toBe(expected);
    expect(queue[0].priority.exploration?.chosen).toBe(pick.chosen);
    expect(queue[0].priority.reason).toMatch(/^Exploration pick/);
    // Only the head moves; the rest keeps the estimate's order.
    expect(queue.slice(1).map((entry) => entry.lead.fullName)).toEqual(
      ["Mailbox", "No answer", "Untouched"].filter((name) => name !== expected),
    );
    // And the dialer takes the same lead the preview shows.
    expect(getNextEligibleLead({ listId })?.fullName).toBe(expected);
    expect(getQueuePreview(listId, 1)[0].fullName).toBe(expected);
  });

  it("never explores across passes", () => {
    getDb().delete(leads).run();
    seed("Busy, never tried", { notes: "BUSY" });
    seed("Mailbox, tried", { notes: "vm left", attemptCount: 1, status: "attempted", lastOutcome: "no_answer" });

    for (let i = 0; i < 20; i += 1) {
      expect(queueNames()[0]).toBe("Busy, never tried");
      tickClock();
    }
  });

  it("does nothing when switched off", () => {
    clockWhere(true);
    updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2, explorationEnabled: false });

    expect(queueNames()[0]).toBe("Mailbox");
  });
});

describe("what the queue reports about each lead", () => {
  it("carries the estimate, tier, outcome, attempts and reason", () => {
    seed("Busy", { notes: "BUSY", attemptCount: 1, lastOutcome: "busy" });

    const [entry] = rankedQueue({ listId });
    expect(entry.priority.state).toBe("busy");
    expect(entry.priority.tier).toBe("lowest");
    expect(entry.priority.score).toBeLessThan(5);
    expect(entry.priority.currentOutcome).toEqual({ label: "Busy", source: "call" });
    expect(entry.priority.attempts).toBe(1);
    expect(entry.priority.reason).toContain("busy");
    expect(entry.priority.reason).toContain("team sheet 1 of 74");
  });
});
