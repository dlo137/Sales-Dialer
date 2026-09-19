import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { callAttempts, leadLists, leads, suppressionList } from "@/db/schema";
import { rankedQueue } from "@/lib/dialing/engine";
import { invalidatePickupModel } from "@/lib/dialing/history";
import { queryLeads } from "@/services/leads";
import { DEFAULT_SETTINGS, updateSettings } from "@/services/settings";
import { DEFAULT_LEAD_QUERY, type LeadQuery } from "@/services/types";

/**
 * The order a list opens in.
 *
 * Best chance of a pickup first, on the same estimate the dialer's queue uses,
 * with every lead the dialer will never call below every lead it will.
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

function listNames(query: Partial<LeadQuery> = {}): string[] {
  return queryLeads(listId, { ...DEFAULT_LEAD_QUERY, pageSize: 500, ...query }).rows.map(
    (lead) => lead.fullName ?? "",
  );
}

beforeEach(() => {
  const db = getDb();
  db.delete(callAttempts).run();
  db.delete(leads).run();
  db.delete(leadLists).run();
  db.delete(suppressionList).run();
  updateSettings({ ...DEFAULT_SETTINGS, shuffleEnabled: false, explorationEnabled: false });
  invalidatePickupModel();
  tail = 0;

  const now = Math.floor(Date.now() / 1000);
  listId = db
    .insert(leadLists)
    .values({ name: "Wilmington", createdAt: now, updatedAt: now })
    .returning()
    .get().id;
});

describe("the order a list opens in", () => {
  it("is the dialer's order, highest pickup chance first", () => {
    seed("Untouched", {});
    seed("Busy", { notes: "BUSY" });
    seed("Mailbox full", { notes: "VM FULL" });
    seed("No answer", { coworkerNotes: JSON.stringify({ JM: "na" }) });
    seed("Left a message", { notes: "VM LEFT" });

    const rows = queryLeads(listId, { ...DEFAULT_LEAD_QUERY, pageSize: 50 }).rows;
    const scores = rows.map((lead) => lead.priority.score);

    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(rows.map((lead) => lead.fullName)).toEqual(
      rankedQueue({ listId }).map((entry) => entry.lead.fullName),
    );
    expect(rows.at(-1)?.fullName).toBe("Busy");
  });

  it("puts every lead the dialer will never call below every lead it will", () => {
    seed("Busy", { notes: "BUSY" });
    seed("Booked by a teammate", { notes: "VM LEFT", coworkerNotes: JSON.stringify({ DW: "booked" }) });
    seed("Marked DNC", { notes: "VM LEFT", isDnc: true });
    seed("Completed", { notes: "VM LEFT", status: "completed" });
    seed("Out of attempts", { notes: "VM LEFT", attemptCount: DEFAULT_SETTINGS.maxAttempts });
    seed("No number", { notes: "VM LEFT", phonePrimary: null });
    seed("Untouched", {});

    const names = listNames();
    // Busy is the worst estimate still callable, and still sits above every
    // voicemail the dialer will never reach.
    expect(names.slice(0, 2)).toEqual(["Untouched", "Busy"]);
    expect(names.slice(2).sort()).toEqual(
      ["Booked by a teammate", "Completed", "Marked DNC", "No number", "Out of attempts"].sort(),
    );
  });

  it("keeps a suppressed number below the callable leads", () => {
    const now = Math.floor(Date.now() / 1000);
    const suppressed = seed("Suppressed", { notes: "VM LEFT" });
    seed("Busy", { notes: "BUSY" });
    getDb()
      .insert(suppressionList)
      .values({ phoneNumber: suppressed.phonePrimary!, createdAt: now })
      .run();

    expect(listNames()).toEqual(["Busy", "Suppressed"]);
  });

  it("pages through the same order it would show all at once", () => {
    // Mostly untouched leads, as a fresh import is, with worked ones scattered
    // through: the untouched ones are read a page at a time, the rest in full.
    const notes = ["VM LEFT", "BUSY", "na", "VM FULL", "Margaruite", "ni"];
    for (let i = 0; i < 60; i++) {
      seed(`Lead ${i}`, i % 5 === 0 ? { notes: notes[(i / 5) % notes.length] } : {});
    }
    seed("Out of attempts", { attemptCount: DEFAULT_SETTINGS.maxAttempts });

    const whole = listNames();
    const paged: string[] = [];
    for (let page = 1; page <= 7; page++) paged.push(...listNames({ page, pageSize: 9 }));

    expect(whole).toHaveLength(61);
    expect(paged).toEqual(whole);
    // Closed last: out of attempts still has an estimate; the two "ni" leads
    // were closed by a note and have none.
    expect(whole.slice(-3)).toEqual(["Out of attempts", "Lead 25", "Lead 55"]);
  });

  it("still narrows to the search and filter", () => {
    seed("Ana Lopez", { notes: "VM LEFT" });
    seed("Ana Ruiz", { notes: "BUSY" });
    seed("Ben Ortiz", { notes: "VM FULL" });
    seed("Ana Called", { attemptCount: 1, lastOutcome: "no_answer" });

    expect(listNames({ search: "ana" })).toEqual(["Ana Lopez", "Ana Called", "Ana Ruiz"]);
    expect(listNames({ search: "ana", filter: "uncalled" })).toEqual(["Ana Lopez", "Ana Ruiz"]);

    const page = queryLeads(listId, { ...DEFAULT_LEAD_QUERY, search: "ana", pageSize: 2 });
    expect(page.total).toBe(3);
    expect(page.totalPages).toBe(2);
  });
});
