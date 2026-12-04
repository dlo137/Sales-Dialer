import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { callAttempts, dialingSessions, leadLists, leads } from "@/db/schema";
import { countRemaining, getNextEligibleLead } from "@/lib/dialing/engine";
import { citiesForList, queryLeads, updateLead } from "@/services/leads";
import { sessionCities, startOrResumeSession } from "@/services/sessions";
import { DEFAULT_SETTINGS, updateSettings } from "@/services/settings";
import { DEFAULT_LEAD_QUERY } from "@/services/types";

const NOW = () => Math.floor(Date.now() / 1000);
let listId: number;

function seed(city: string | null, phoneTail: string) {
  const now = NOW();
  return getDb()
    .insert(leads)
    .values({
      listId,
      fullName: `Lead ${phoneTail}`,
      city,
      phonePrimary: `+1407555${phoneTail}`,
      phonePrimaryRaw: `407555${phoneTail}`,
      status: "new",
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
}

beforeEach(() => {
  const db = getDb();
  db.delete(callAttempts).run();
  db.delete(dialingSessions).run();
  db.delete(leads).run();
  db.delete(leadLists).run();
  updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2 });

  const now = NOW();
  listId = db
    .insert(leadLists)
    .values({ name: "Cities", createdAt: now, updatedAt: now })
    .returning()
    .get().id;

  seed("Orlando", "0001");
  seed("Orlando", "0002");
  seed("Tampa", "0003");
  seed(null, "0004");
  seed("  Orlando  ", "0005");
});

describe("citiesForList", () => {
  it("groups by trimmed city, commonest first", () => {
    expect(citiesForList(listId)).toEqual([
      { city: "Orlando", count: 3 },
      { city: "", count: 1 },
      { city: "Tampa", count: 1 },
    ]);
  });
});

describe("list view filtering", () => {
  const query = (cities?: string[]) =>
    queryLeads(listId, { ...DEFAULT_LEAD_QUERY, cities, pageSize: 50 });

  it("shows every lead when no city is selected", () => {
    expect(query().total).toBe(5);
    expect(query([]).total).toBe(5);
  });

  it("shows only the selected cities", () => {
    expect(query(["Orlando"]).total).toBe(3);
    expect(query(["Tampa"]).total).toBe(1);
    expect(query(["Orlando", "Tampa"]).total).toBe(4);
  });

  it("treats the empty string as the no-city bucket", () => {
    const page = query([""]);
    expect(page.total).toBe(1);
    expect(page.rows[0].city).toBeNull();
  });
});

describe("dialing queue filtering", () => {
  it("only offers leads from the chosen cities", () => {
    for (let i = 0; i < 6; i++) {
      const next = getNextEligibleLead({ listId, cities: ["Tampa"] });
      expect(next?.city).toBe("Tampa");
    }
  });

  it("counts remaining within the filter", () => {
    expect(countRemaining(listId)).toBe(5);
    expect(countRemaining(listId, ["Orlando"])).toBe(3);
    expect(countRemaining(listId, [""])).toBe(1);
  });

  it("runs dry once the filtered cities are exhausted", () => {
    const only = getNextEligibleLead({ listId, cities: ["Tampa"] });
    expect(only).not.toBeNull();
    getDb().update(leads).set({ status: "completed" }).where(eq(leads.id, only!.id)).run();
    expect(getNextEligibleLead({ listId, cities: ["Tampa"] })).toBeNull();
    expect(getNextEligibleLead({ listId, cities: ["Orlando"] })?.city).toBe("Orlando");
  });
});

describe("session city filter", () => {
  it("persists the selection and reads it back", () => {
    const session = startOrResumeSession(listId, undefined, ["Orlando", "Tampa"]);
    expect(sessionCities(session)).toEqual(["Orlando", "Tampa"]);
  });

  it("treats no selection as the whole list", () => {
    const session = startOrResumeSession(listId, undefined, []);
    expect(session.cityFilter).toBeNull();
    expect(sessionCities(session)).toBeNull();
  });

  it("keeps the filter when the session is resumed", () => {
    const first = startOrResumeSession(listId, undefined, ["Orlando"]);
    const resumed = startOrResumeSession(listId);
    expect(resumed.id).toBe(first.id);
    expect(sessionCities(resumed)).toEqual(["Orlando"]);
  });

  it("replaces the filter when a new selection is given", () => {
    startOrResumeSession(listId, undefined, ["Orlando"]);
    const changed = startOrResumeSession(listId, undefined, ["Tampa"]);
    expect(sessionCities(changed)).toEqual(["Tampa"]);
  });

  it("survives unparseable stored text rather than dialing nobody", () => {
    const session = startOrResumeSession(listId, undefined, ["Orlando"]);
    getDb()
      .update(dialingSessions)
      .set({ cityFilter: "not json" })
      .where(eq(dialingSessions.id, session.id))
      .run();
    const reread = getDb().select().from(dialingSessions).all()[0];
    expect(sessionCities(reread)).toBeNull();
  });
});

describe("editing a lead's city", () => {
  it("moves the lead between filter buckets", () => {
    const tampa = queryLeads(listId, { ...DEFAULT_LEAD_QUERY, cities: ["Tampa"], pageSize: 50 });
    expect(tampa.total).toBe(1);

    updateLead(tampa.rows[0].id, { city: "Orlando" });

    expect(queryLeads(listId, { ...DEFAULT_LEAD_QUERY, cities: ["Tampa"], pageSize: 50 }).total).toBe(0);
    expect(queryLeads(listId, { ...DEFAULT_LEAD_QUERY, cities: ["Orlando"], pageSize: 50 }).total).toBe(4);
    expect(citiesForList(listId)).toEqual([
      { city: "Orlando", count: 4 },
      { city: "", count: 1 },
    ]);
  });

  it("keeps the address fields it is given", () => {
    const page = queryLeads(listId, { ...DEFAULT_LEAD_QUERY, cities: ["Tampa"], pageSize: 50 });
    const saved = updateLead(page.rows[0].id, {
      address: "12 Oak St",
      city: "Orlando",
      state: "FL",
      postalCode: "32801",
    });
    expect(saved?.address).toBe("12 Oak St");
    expect(saved?.city).toBe("Orlando");
    expect(saved?.state).toBe("FL");
    expect(saved?.postalCode).toBe("32801");
  });
});
