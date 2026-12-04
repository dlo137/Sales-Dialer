import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { callAttempts, leadLists, leads, settings } from "@/db/schema";
import {
  canCreateList,
  canPlaceCall,
  checkCallAllowed,
  FREE_LIMITS,
  freeCallsUsed,
  getFreeCallsRemaining,
  isListLocked,
  isPro,
  recordFreeCall,
  setCachedEntitlement,
} from "@/lib/entitlements/freeTier";
import { setEntitlementProvider, stubProvider, type EntitlementProvider } from "@/lib/entitlements/provider";
import { dialNumber, redialCall, startCall } from "@/services/calls";
import { EMPTY_IMPORT_ROW } from "@/lib/imports/types";
import { commitImport } from "@/services/imports";
import { createList, duplicateList, listsWithStats, updateList } from "@/services/lists";
import { getSettings, updateSettings } from "@/services/settings";
import { __clearSecureStore } from "./helpers/expoSecureStoreStub";

const db = getDb();

beforeEach(() => {
  db.delete(callAttempts).run();
  db.delete(leads).run();
  db.delete(leadLists).run();
  db.delete(settings).run();
  __clearSecureStore();
  setEntitlementProvider(stubProvider);
  setCachedEntitlement(false);
});

/** Pretend `n` calls were already counted. */
function useCalls(n: number) {
  for (let i = 0; i < n; i++) recordFreeCall();
}

function seedLead(phone = "+14075550100") {
  const list = db.insert(leadLists).values({ name: "L", sourceType: "manual" }).returning().get();
  const lead = db
    .insert(leads)
    .values({ listId: list.id, fullName: "Ann", phonePrimary: phone, phonePrimaryRaw: phone })
    .returning()
    .get();
  return { list, lead };
}

describe("call attempts", () => {
  it.each([
    [0, true, 25],
    [24, true, 1],
    [25, false, 0],
    [26, false, 0],
  ])("after %i calls: allowed %s, %i left", async (used, allowed, remaining) => {
    useCalls(used);
    const check = await canPlaceCall();
    expect(check.allowed).toBe(allowed);
    expect(check.remaining).toBe(remaining);
    expect(getFreeCallsRemaining()).toBe(remaining);
    if (!allowed) expect(check.reason).toBe("call_limit");
  });

  it("seeds from attempts already on record, leaving out faults nobody answered", () => {
    const { lead, list } = seedLead();
    const base = { leadId: lead.id, listId: list.id, phoneNumber: "+14075550100", attemptNumber: 1 };
    db.insert(callAttempts)
      .values([
        { ...base, errorMessage: "[31487] No answer" },
        { ...base, errorMessage: null },
        // An app or network fault before anyone answered: not counted.
        { ...base, errorMessage: "[53000] Signalling failed" },
        // A fault after they answered still was a call.
        { ...base, errorMessage: "[53000] Signalling failed", answeredAt: 100 },
      ])
      .run();
    expect(freeCallsUsed()).toBe(3);
  });

  it("counts a placed call, writes nothing and dials nothing past the limit", async () => {
    const { lead } = seedLead();
    useCalls(FREE_LIMITS.maxCallAttempts - 1);

    const last = await startCall({ leadId: lead.id });
    expect(last.ok).toBe(true);
    expect(freeCallsUsed()).toBe(FREE_LIMITS.maxCallAttempts);
    expect(db.select().from(callAttempts).all()).toHaveLength(1);

    // The redial is refused (on the free plan's single attempt, before the
    // call limit is even reached) and the open attempt is left alone.
    const again = await redialCall({ leadId: lead.id });
    expect(again.ok).toBe(false);
    expect(db.select().from(callAttempts).all()).toHaveLength(1);
    expect(db.select().from(callAttempts).get()!.callState).toBe("DIALING");

    const quick = await dialNumber("4075550199", () => {});
    expect(quick).toMatchObject({ ok: false, code: "call_limit" });
  });

  it("survives losing the database, through the Keychain copy", () => {
    useCalls(20);
    db.delete(settings).run(); // the reinstall
    expect(freeCallsUsed()).toBe(20);
    __clearSecureStore(); // and the Keychain too
    expect(freeCallsUsed()).toBe(0);
  });

  it("does not hand calls back when a list and its attempts are deleted", () => {
    const { lead, list } = seedLead();
    db.insert(callAttempts)
      .values({ leadId: lead.id, listId: list.id, phoneNumber: "+14075550100", attemptNumber: 1 })
      .run();
    recordFreeCall();
    expect(freeCallsUsed()).toBe(2);
    db.delete(leadLists).run();
    expect(freeCallsUsed()).toBe(2);
  });
});

describe("lead lists", () => {
  it("makes a second list, but locked, and unlocks it with Pro", async () => {
    expect((await canCreateList()).allowed).toBe(true);
    const first = createList({ name: "One" });
    expect(isListLocked(first.id)).toBe(false);

    expect(await canCreateList()).toEqual({ allowed: false, reason: "list_limit" });
    const second = createList({ name: "Two" });
    expect(db.select().from(leadLists).all()).toHaveLength(2);
    expect(isListLocked(second.id)).toBe(true);
    expect(listsWithStats().find((list) => list.id === second.id)?.locked).toBe(true);

    // Usable first, even though the locked one was updated more recently.
    expect(listsWithStats().map((list) => list.name)).toEqual(["One", "Two"]);
    updateList(first.id, { name: "One" });
    updateList(second.id, { name: "Two" });
    expect(listsWithStats().map((list) => list.locked)).toEqual([false, true]);

    setCachedEntitlement(true);
    expect(isListLocked(second.id)).toBe(false);
  });

  it("refuses calls on a locked list, writing nothing", async () => {
    createList({ name: "One" });
    const locked = createList({ name: "Two" });
    const lead = db
      .insert(leads)
      .values({ listId: locked.id, fullName: "Cy", phonePrimary: "+14075550102" })
      .returning()
      .get();
    expect(await startCall({ leadId: lead.id })).toMatchObject({ ok: false, code: "list_locked" });
    expect(db.select().from(callAttempts).all()).toHaveLength(0);
    expect(freeCallsUsed()).toBe(0);
  });

  it("counts archived lists", async () => {
    const first = createList({ name: "One" });
    updateList(first.id, { isArchived: true });
    expect((await canCreateList()).allowed).toBe(false);
  });

  it("keeps the oldest list open when there were already several", () => {
    db.insert(leadLists).values([{ name: "A", createdAt: 1 }, { name: "B", createdAt: 2 }]).run();
    const [a, b] = db.select().from(leadLists).orderBy(leadLists.createdAt).all();
    expect(isListLocked(a.id)).toBe(false);
    expect(isListLocked(b.id)).toBe(true);
  });

  it("refuses duplicating, importing into a new list or a locked one, but not into the open one", () => {
    const first = createList({ name: "One" });
    expect(duplicateList(first.id)).toMatchObject({ ok: false, reason: "list_limit" });

    const rows = [{ ...EMPTY_IMPORT_ROW, fullName: "Bo", phonePrimary: "4075550101" }];
    expect(
      commitImport({ newListName: "Two", sourceType: "csv", duplicateStrategy: "skip", rows }),
    ).toMatchObject({ ok: false, reason: "list_limit" });
    const locked = createList({ name: "Three" });
    expect(
      commitImport({ listId: locked.id, sourceType: "csv", duplicateStrategy: "skip", rows }),
    ).toMatchObject({ ok: false, reason: "list_limit" });
    expect(db.select().from(leads).all()).toHaveLength(0);

    const into = commitImport({ listId: first.id, sourceType: "csv", duplicateStrategy: "skip", rows });
    expect(into).toMatchObject({ ok: true, imported: 1 });
  });
});

describe("Pro", () => {
  it("skips every check", async () => {
    setCachedEntitlement(true);
    useCalls(100);
    createList({ name: "One" });
    expect(checkCallAllowed().allowed).toBe(true);
    expect((await canCreateList()).allowed).toBe(true);
    expect(isListLocked(createList({ name: "Two" }).id)).toBe(false);
  });

  it("stays Pro offline when the last answer was Pro", async () => {
    setCachedEntitlement(true);
    const offline: EntitlementProvider = {
      ...stubProvider,
      getStatus: () => Promise.reject(new Error("offline")),
    };
    setEntitlementProvider(offline);
    useCalls(30);
    expect(await isPro()).toBe(true);
    expect((await canPlaceCall()).allowed).toBe(true);
  });

  it("takes a confirmed answer from the store", async () => {
    setEntitlementProvider({ ...stubProvider, getStatus: async () => true });
    expect(await isPro()).toBe(true);
    setEntitlementProvider({ ...stubProvider, getStatus: async () => false });
    expect(await isPro()).toBe(false);
  });
});

describe("dialing settings", () => {
  it("starts a new install on 1 attempt, a 5 s delay and an 11 s ring", () => {
    expect(getSettings()).toMatchObject({ maxAttempts: 1, betweenCallDelay: 5, ringDuration: 11 });
    setCachedEntitlement(true);
    expect(getSettings()).toMatchObject({ maxAttempts: 1, betweenCallDelay: 5, ringDuration: 11 });
  });

  it("holds a free user inside the free ranges without overwriting what was saved", () => {
    updateSettings({ maxAttempts: 3, betweenCallDelay: 2, ringDuration: 30 });
    expect(getSettings()).toMatchObject({ maxAttempts: 1, betweenCallDelay: 4, ringDuration: 17 });

    // Values already inside the free ranges pass through.
    updateSettings({ betweenCallDelay: 9, ringDuration: 10 });
    expect(getSettings()).toMatchObject({ betweenCallDelay: 9, ringDuration: 10 });
    updateSettings({ betweenCallDelay: 40 });
    expect(getSettings().betweenCallDelay).toBe(15);

    // Upgrading brings back exactly what was chosen.
    updateSettings({ betweenCallDelay: 2, ringDuration: 30 });
    setCachedEntitlement(true);
    expect(getSettings()).toMatchObject({ maxAttempts: 3, betweenCallDelay: 2, ringDuration: 30 });
  });
});
