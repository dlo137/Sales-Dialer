import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { leadLists, leads, callAttempts } from "@/db/schema";
import { dashboardStats, listsWithStats } from "@/services/lists";

const NOW = () => Math.floor(Date.now() / 1000);

let listA: number;
let listB: number;

function addLead(listId: number, phone: string, overrides: Record<string, unknown> = {}) {
  const now = NOW();
  return getDb()
    .insert(leads)
    .values({
      listId,
      fullName: "Lead",
      phonePrimary: phone,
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
  listA = db.insert(leadLists).values({ name: "A", createdAt: now, updatedAt: now }).returning().get().id;
  listB = db.insert(leadLists).values({ name: "B", createdAt: now, updatedAt: now }).returning().get().id;
});

describe("per-list statistics", () => {
  it("counts each list's own leads, not one row per list", () => {
    addLead(listA, "+14075550001");
    addLead(listA, "+14075550002");
    addLead(listA, "+14075550003");
    addLead(listB, "+14075550004");

    const stats = listsWithStats();
    const a = stats.find((l) => l.id === listA)!;
    const b = stats.find((l) => l.id === listB)!;

    expect(a.totalLeads).toBe(3);
    expect(b.totalLeads).toBe(1);
  });

  it("reports a list with no leads as empty rather than inheriting another list's count", () => {
    addLead(listA, "+14075550001");
    const b = listsWithStats().find((l) => l.id === listB)!;
    expect(b.totalLeads).toBe(0);
    expect(b.remaining).toBe(0);
    expect(b.completionPct).toBe(0);
  });

  it("excludes finished, DNC and unusable leads from remaining", () => {
    addLead(listA, "+14075550001");
    addLead(listA, "+14075550002", { status: "answered", attemptCount: 1 });
    addLead(listA, "+14075550003", { isDnc: true });
    addLead(listA, null as unknown as string);
    addLead(listA, "+14075550005", { attemptCount: 2, status: "max_attempts" });

    const a = listsWithStats().find((l) => l.id === listA)!;
    expect(a.totalLeads).toBe(5);
    expect(a.remaining).toBe(1);
    expect(a.completionPct).toBe(80);
  });

  it("counts contacted leads by attempts made", () => {
    addLead(listA, "+14075550001", { attemptCount: 1, status: "attempted" });
    addLead(listA, "+14075550002", { attemptCount: 2, status: "max_attempts" });
    addLead(listA, "+14075550003");

    const a = listsWithStats().find((l) => l.id === listA)!;
    expect(a.contacted).toBe(2);
  });

  it("ignores archived leads in the totals", () => {
    addLead(listA, "+14075550001");
    addLead(listA, "+14075550002", { isArchived: true });

    const a = listsWithStats().find((l) => l.id === listA)!;
    expect(a.totalLeads).toBe(1);
  });

  it("hides archived lists unless asked for them", () => {
    getDb().update(leadLists).set({ isArchived: true }).run();
    expect(listsWithStats()).toHaveLength(0);
    expect(listsWithStats(true)).toHaveLength(2);
  });
});

describe("dashboard statistics", () => {
  it("aggregates across every list", () => {
    addLead(listA, "+14075550001");
    addLead(listA, "+14075550002");
    addLead(listB, "+14075550003");

    const stats = dashboardStats();
    expect(stats.totalLists).toBe(2);
    expect(stats.totalLeads).toBe(3);
    expect(stats.remaining).toBe(3);
  });

  it("counts follow-ups that are scheduled", () => {
    addLead(listA, "+14075550001", { followUpAt: NOW() + 3600, status: "follow_up" });
    addLead(listA, "+14075550002");

    expect(dashboardStats().followUps).toBe(1);
  });

  it("counts calls made today", () => {
    const lead = addLead(listA, "+14075550001");
    const now = NOW();
    getDb()
      .insert(callAttempts)
      .values({
        leadId: lead.id,
        listId: listA,
        attemptNumber: 1,
        provider: "mock",
        phoneNumber: "+14075550001",
        callState: "COMPLETED",
        outcome: "answered",
        createdAt: now,
      })
      .run();

    const stats = dashboardStats();
    expect(stats.callsToday).toBe(1);
    expect(stats.reachedToday).toBe(1);
  });
});
