import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { callAttempts, dialingSessions, leadLists, leads } from "@/db/schema";
import { bucketForLead, LEAD_BUCKETS } from "@/lib/dialing/buckets";
import { queryLeads } from "@/services/leads";
import { listOutcomeBreakdown, listsWithStats } from "@/services/lists";
import { DEFAULT_LEAD_QUERY } from "@/services/types";

/**
 * Every home-screen bubble opens a list of leads. These hold the number on the
 * bubble to the number of leads behind it, so the two can't drift apart.
 */

const NOW = () => Math.floor(Date.now() / 1000);
let listId: number;
let n = 0;

function addLead(overrides: Record<string, unknown> = {}) {
  const now = NOW();
  n += 1;
  return getDb()
    .insert(leads)
    .values({
      listId,
      fullName: `Lead ${n}`,
      phonePrimary: `+1407555${String(1000 + n)}`,
      status: "new",
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
      ...overrides,
    })
    .returning()
    .get();
}

function opened(query: { bucket?: (typeof LEAD_BUCKETS)[number]; filter?: "due_today" }) {
  return queryLeads(listId, { ...DEFAULT_LEAD_QUERY, filter: query.filter ?? "all", bucket: query.bucket ?? null, pageSize: 500 }).total;
}

beforeEach(() => {
  const db = getDb();
  db.delete(callAttempts).run();
  db.delete(dialingSessions).run();
  db.delete(leads).run();
  db.delete(leadLists).run();
  const now = NOW();
  listId = db.insert(leadLists).values({ name: "Big list", createdAt: now, updatedAt: now }).returning().get().id;

  // A freshly imported sheet: mostly untouched leads, a few with team notes.
  for (let i = 0; i < 40; i++) addLead();
  addLead({ notes: "na" });
  addLead({ notes: "rings thru" });
  addLead({ notes: "vm left" });
  addLead({ notes: "booked" });
  addLead({ notes: "not interested" });
  addLead({ notes: "dnc" });
  addLead({ followUpAt: NOW() - 3600, status: "follow_up" }); // overdue
  addLead({ followUpAt: NOW() + 60, status: "follow_up" }); // later today, or just after midnight
  addLead({ followUpAt: NOW() + 7 * 86400, status: "follow_up" }); // next week
});

describe("home bubbles", () => {
  it("count leads in the list, not calls, in the big circle", () => {
    const list = listsWithStats().find((l) => l.id === listId)!;
    expect(list.totalLeads).toBe(49);
    // The calls figure is the team's recorded dials, a different number entirely.
    expect(listOutcomeBreakdown(listId).totalCalls).toBeLessThan(list.totalLeads);
  });

  it("open exactly the leads each outcome bubble counts", () => {
    const { buckets } = listOutcomeBreakdown(listId);
    for (const bucket of LEAD_BUCKETS) {
      expect(opened({ bucket }), bucket).toBe(buckets[bucket]);
    }
    expect(buckets.noAnswer).toBe(2); // "na" and "rings thru"
    expect(buckets.voicemail).toBe(1);
    expect(buckets.booked).toBe(1);
    expect(buckets.rejects).toBe(1);
    expect(buckets.dnc).toBe(1);
    expect(buckets.followUps).toBe(3);
  });

  it("open exactly the callbacks the Callbacks bubble counts", () => {
    const { callbacksDue } = listOutcomeBreakdown(listId);
    expect(opened({ filter: "due_today" })).toBe(callbacksDue);
    expect(callbacksDue).toBeGreaterThanOrEqual(1); // the overdue one, at least
    expect(callbacksDue).toBeLessThan(3); // never next week's
  });
});

describe("bucketForLead", () => {
  it("reads 'rings thru' as no answer", () => {
    expect(
      bucketForLead({ status: "new", isDnc: false, lastOutcome: null, followUpAt: null, notes: "rings thru", coworkerNotes: null }),
    ).toBe("noAnswer");
  });
});

describe("Calls today bubble", () => {
  function attempt(leadId: number, createdAt: number, outcome: string | null) {
    getDb()
      .insert(callAttempts)
      .values({ leadId, listId, attemptNumber: 1, provider: "device", phoneNumber: "+14075550001", callState: outcome ? "COMPLETED" : "ENDED", outcome, createdAt })
      .run();
  }

  it("counts every call placed today, outcome or not, and none from before", () => {
    const lead = addLead();
    attempt(lead.id, NOW(), "no_answer");
    attempt(lead.id, NOW(), null); // stopped without an outcome: still a call
    attempt(lead.id, NOW() - 3 * 86400, "voicemail"); // days ago

    const result = listOutcomeBreakdown(listId);
    expect(result.callsToday).toBe(2);
    expect(result.appCalls).toBe(3);
  });
});

describe("Total leads and Completed bubbles", () => {
  it("move a lead from Total leads to Completed when it is called, and always add up to the list", () => {
    const before = listOutcomeBreakdown(listId);
    expect(before.uncalled + before.called).toBe(49);
    expect(before.called).toBe(0);

    // A call attempt bumps the lead's attempt count, as startCall does.
    const lead = addLead({ attemptCount: 1, status: "attempted" });
    const after = listOutcomeBreakdown(listId);
    expect(after.called).toBe(1);
    expect(after.uncalled).toBe(before.uncalled);
    expect(after.uncalled + after.called).toBe(50);

    // A second attempt on the same lead doesn't count it twice.
    getDb().update(leads).set({ attemptCount: 2 }).where(eq(leads.id, lead.id)).run();
    expect(listOutcomeBreakdown(listId).called).toBe(1);
  });

  it("opens exactly the leads Completed counts", () => {
    addLead({ attemptCount: 1 });
    addLead({ attemptCount: 3 });
    expect(queryLeads(listId, { ...DEFAULT_LEAD_QUERY, filter: "called", pageSize: 500 }).total).toBe(
      listOutcomeBreakdown(listId).called,
    );
  });
});

describe("one number for 'left to call'", () => {
  it("is the same on the list card, the Total leads circle and the Completed circle, retries or not", () => {
    // Called once and still retryable: in "remaining" but not "left to call".
    addLead({ attemptCount: 1, status: "attempted" });
    addLead({ attemptCount: 1, status: "attempted" });

    const list = listsWithStats().find((l) => l.id === listId)!;
    const circles = listOutcomeBreakdown(listId);
    expect(list.uncalled).toBe(circles.uncalled);
    expect(list.contacted).toBe(circles.called);
    expect(list.uncalled + list.contacted).toBe(list.totalLeads);
  });

  it("leaves archived lists out of 'All lists', as the list totals do", () => {
    const now = NOW();
    const archived = getDb()
      .insert(leadLists)
      .values({ name: "Old", isArchived: true, createdAt: now, updatedAt: now })
      .returning()
      .get().id;
    getDb()
      .insert(leads)
      .values({ listId: archived, fullName: "Old lead", phonePrimary: "+14075559999", status: "new", attemptCount: 0, notes: "na", createdAt: now, updatedAt: now })
      .run();

    const all = listOutcomeBreakdown(null);
    const totals = listsWithStats();
    expect(all.uncalled).toBe(totals.reduce((n, l) => n + l.uncalled, 0));
    expect(all.buckets.noAnswer).toBe(listOutcomeBreakdown(listId).buckets.noAnswer);
  });
});
