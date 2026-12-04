import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { callAttempts, leadLists, settings } from "@/db/schema";
import { endingFromMessage } from "@/lib/calling/endings";
import { readDurable, writeDurable } from "./durableStore";
import { getEntitlementProvider } from "./provider";

/**
 * The free plan: what it allows, and whether this user is on it.
 *
 * Every limit lives here. Services call the sync checks (`checkCallAllowed`,
 * `checkListAllowed`) before writing anything, which is the real enforcement;
 * screens use the same answers to open the paywall early.
 *
 * Pro is read from a cache that is only ever upgraded by a confirmed answer,
 * so a paying user who is offline or on a slow network is never blocked.
 */

export const FREE_LIMITS = {
  maxLists: 1,
  maxCallAttempts: 25,
  /** Dialing settings. Anything past these is Pro. */
  maxAttemptsPerLead: 1,
  /** Delay between calls: 4-15 s on the free plan; shorter or longer is Pro. */
  minCallDelay: 4,
  maxCallDelay: 15,
  /** The longest ring; 18-45 s is Pro. */
  maxRingDuration: 17,
} as const;

export type CallCheck = { allowed: boolean; remaining: number; reason?: "call_limit" };
export type ListCheck = { allowed: boolean; reason?: "list_limit" };

/** What a service returns instead of doing the work when the free plan is used up. */
export type CallLimitResult = { ok: false; code: "call_limit"; message: string };
export type ListLimitResult = { ok: false; reason: "list_limit"; message: string };
export type ListLockedResult = { ok: false; code: "list_locked"; message: string };

export const CALL_LIMIT_MESSAGE = `You've used all ${FREE_LIMITS.maxCallAttempts} free calls. Upgrade to keep dialing.`;
export const LIST_LIMIT_MESSAGE = `The free plan includes ${FREE_LIMITS.maxLists} lead list. Upgrade for unlimited lists.`;

const KEYS = {
  callsUsed: "freeTier.callsUsed",
  pro: "entitlement.pro",
  checkedAt: "entitlement.checkedAt",
  devPlan: "dev.planOverride",
} as const;

/* -------------------------------------------------------- listeners --- */

const listeners = new Set<() => void>();
let version = 0;

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** For `useSyncExternalStore`: anything that changes the plan or the count. */
export function subscribeFreeTier(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function freeTierVersion(): number {
  return version;
}

/* ------------------------------------------------------- local rows --- */

function readSetting(key: string): string | null {
  return getDb().select().from(settings).where(eq(settings.key, key)).get()?.value ?? null;
}

function writeSetting(key: string, value: string): void {
  const now = Math.floor(Date.now() / 1000);
  getDb()
    .insert(settings)
    .values({ key, value, updatedAt: now })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: now } })
    .run();
}

function deleteSetting(key: string): void {
  getDb().delete(settings).where(eq(settings.key, key)).run();
}

const toCount = (value: string | null) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/* ------------------------------------------------------ entitlement --- */

const isDev = () => typeof __DEV__ !== "undefined" && __DEV__;

export type DevPlan = "free" | "pro" | null;

/*
 * Both are read from the database once and then held in memory: the plan is
 * asked about on every call and every render of the counter.
 */
let devPlan: DevPlan | undefined;
let cachedPro: boolean | undefined;

/** The dev-menu override. Ignored entirely outside development builds. */
export function getDevPlan(): DevPlan {
  if (!isDev()) return null;
  if (devPlan === undefined) {
    const value = readSetting(KEYS.devPlan);
    devPlan = value === "free" || value === "pro" ? value : null;
  }
  return devPlan;
}

export function setDevPlan(plan: DevPlan): void {
  if (!isDev()) return;
  if (plan) writeSetting(KEYS.devPlan, plan);
  else deleteSetting(KEYS.devPlan);
  devPlan = plan;
  notify();
}

/** Pro, from the last confirmed answer. Never waits on the network. */
export function isProCached(): boolean {
  const dev = getDevPlan();
  if (dev) return dev === "pro";
  if (cachedPro === undefined) cachedPro = readSetting(KEYS.pro) === "1";
  return cachedPro;
}

/** Store a confirmed answer: after a purchase, a restore, or a status check. */
export function setCachedEntitlement(pro: boolean): void {
  writeSetting(KEYS.pro, pro ? "1" : "0");
  writeSetting(KEYS.checkedAt, String(Math.floor(Date.now() / 1000)));
  cachedPro = pro;
  notify();
}

const STATUS_TIMEOUT_MS = 4000;

/**
 * Ask the store, and keep the answer. An answer that doesn't come, or comes
 * back unknown, leaves the cache alone, so a Pro user stays Pro offline.
 */
export async function refreshEntitlement(): Promise<boolean> {
  try {
    const status = await Promise.race([
      getEntitlementProvider().getStatus(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), STATUS_TIMEOUT_MS)),
    ]);
    if (status !== null) setCachedEntitlement(status);
  } catch {
    // Unknown: keep what we had.
  }
  return isProCached();
}

export async function isPro(): Promise<boolean> {
  return refreshEntitlement();
}

/* ------------------------------------------------------------ calls --- */

/**
 * Calls the attempt table can vouch for: every attempt on record, less those
 * that ended in a fault without ever being answered. Only used to seed the
 * counter the first time it is read, so a user who was calling before the free
 * plan existed starts from what they have already used.
 */
function callsOnRecord(): number {
  const rows = getDb()
    .select({ errorMessage: callAttempts.errorMessage, answeredAt: callAttempts.answeredAt })
    .from(callAttempts)
    .all();
  return rows.filter((row) => !(row.answeredAt === null && endingFromMessage(row.errorMessage)?.kind === "error"))
    .length;
}

/** The stored count: the higher of the database and its Keychain mirror. */
function storedCallsUsed(): number | null {
  const local = readSetting(KEYS.callsUsed);
  const durable = readDurable(KEYS.callsUsed);
  if (local === null && durable === null) return null;
  return Math.max(toCount(local), toCount(durable));
}

function storeCallsUsed(count: number): void {
  const value = String(Math.max(0, count));
  writeSetting(KEYS.callsUsed, value);
  writeDurable(KEYS.callsUsed, value);
  notify();
}

/**
 * Free calls used, for the life of the account on this phone.
 *
 * Kept as a counter, not counted from the attempt table: deleting a list
 * deletes its attempts, which would hand the calls back. The Keychain copy
 * survives a reinstall, and the higher of the two wins.
 */
export function freeCallsUsed(): number {
  const stored = storedCallsUsed();
  if (stored !== null) return stored;
  const seeded = callsOnRecord();
  storeCallsUsed(seeded);
  return seeded;
}

/** Count one call: the provider has taken the number. */
export function recordFreeCall(): void {
  storeCallsUsed(freeCallsUsed() + 1);
}

/** Give a call back: it failed on our side before anyone could pick up. */
export function refundFreeCall(): void {
  storeCallsUsed(freeCallsUsed() - 1);
}

export function getFreeCallsRemaining(): number {
  if (isProCached()) return Number.POSITIVE_INFINITY;
  return Math.max(0, FREE_LIMITS.maxCallAttempts - freeCallsUsed());
}

/** The enforcement point. Pro skips the count entirely. */
export function checkCallAllowed(): CallCheck {
  if (isProCached()) return { allowed: true, remaining: Number.POSITIVE_INFINITY };
  const remaining = Math.max(0, FREE_LIMITS.maxCallAttempts - freeCallsUsed());
  return remaining > 0 ? { allowed: true, remaining } : { allowed: false, remaining: 0, reason: "call_limit" };
}

export async function canPlaceCall(): Promise<CallCheck> {
  return checkCallAllowed();
}

/* ------------------------------------------------------------ lists --- */

/** Every list there is, archived ones too, so archiving can't free a slot. */
export function listCount(): number {
  return getDb().select({ count: sql<number>`count(*)` }).from(leadLists).get()?.count ?? 0;
}

export function checkListAllowed(): ListCheck {
  if (isProCached()) return { allowed: true };
  return listCount() < FREE_LIMITS.maxLists ? { allowed: true } : { allowed: false, reason: "list_limit" };
}

export async function canCreateList(): Promise<ListCheck> {
  return checkListAllowed();
}

/**
 * The lists a free user can work: the oldest ones, up to the limit. Lists made
 * past that are kept, shown greyed out, and unlock the moment the user is Pro.
 * Null means every list is open.
 */
export function unlockedListIds(): Set<number> | null {
  if (isProCached()) return null;
  const rows = getDb()
    .select({ id: leadLists.id })
    .from(leadLists)
    .orderBy(leadLists.createdAt, leadLists.id)
    .limit(FREE_LIMITS.maxLists)
    .all();
  return new Set(rows.map((row) => row.id));
}

export function isListLocked(listId: number): boolean {
  const open = unlockedListIds();
  return open !== null && !open.has(listId);
}

export const LIST_LOCKED_MESSAGE = "This list is locked on the free plan. Upgrade to Pro to use it.";

export function listLockedResult(): ListLockedResult {
  return { ok: false, code: "list_locked", message: LIST_LOCKED_MESSAGE };
}

export function listLimitResult(): ListLimitResult {
  return { ok: false, reason: "list_limit", message: LIST_LIMIT_MESSAGE };
}

export function callLimitResult(): CallLimitResult {
  return { ok: false, code: "call_limit", message: CALL_LIMIT_MESSAGE };
}

/* -------------------------------------------------------------- dev --- */

/** Development only: start the free calls over from zero. */
export function resetFreeCallCounter(): void {
  if (!isDev()) return;
  // Zero rather than deleted, so the next read doesn't re-seed from history.
  storeCallsUsed(0);
}
