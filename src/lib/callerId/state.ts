import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { settings } from "@/db/schema";

/**
 * What the phone last heard about the user's caller ID, kept in the local
 * settings table.
 *
 * Display and an early "verify first" prompt only. Supabase is the source of
 * truth, and the voice webhook decides on every call from its own rows, so a
 * stale or edited cache can't make a call show a number it shouldn't.
 */

export type CallerIdStatus = "none" | "pending" | "verified" | "failed";
export type CallerIdFallback = "block" | "shared";

export type CallerIdState = {
  status: CallerIdStatus;
  /** The number the status is about, in E.164. */
  phone: string | null;
  /** What the server does without a verified number. */
  fallback: CallerIdFallback;
};

const KEYS = {
  status: "callerId.status",
  phone: "callerId.phone",
  fallback: "callerId.fallback",
  /** The profile number last saved on the server, to know when to send it again. */
  syncedPhone: "account.syncedPhone",
} as const;

export type CallerIdUnverifiedResult = { ok: false; code: "caller_id_unverified"; message: string };

export const CALLER_ID_MESSAGE = "Verify your caller ID before calling, so leads see your own number.";

export function callerIdUnverifiedResult(): CallerIdUnverifiedResult {
  return { ok: false, code: "caller_id_unverified", message: CALLER_ID_MESSAGE };
}

/* -------------------------------------------------------- listeners --- */

const listeners = new Set<() => void>();
let version = 0;

export function subscribeCallerId(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function callerIdVersion(): number {
  return version;
}

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/* ------------------------------------------------------------ store --- */

function read(key: string): string | null {
  return getDb().select().from(settings).where(eq(settings.key, key)).get()?.value ?? null;
}

function write(key: string, value: string | null): void {
  const db = getDb();
  if (value === null) {
    db.delete(settings).where(eq(settings.key, key)).run();
    return;
  }
  const now = Math.floor(Date.now() / 1000);
  db.insert(settings)
    .values({ key, value, updatedAt: now })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: now } })
    .run();
}

function toStatus(value: string | null): CallerIdStatus {
  return value === "pending" || value === "verified" || value === "failed" ? value : "none";
}

export function getCallerIdState(): CallerIdState {
  return {
    status: toStatus(read(KEYS.status)),
    phone: read(KEYS.phone),
    fallback: read(KEYS.fallback) === "shared" ? "shared" : "block",
  };
}

export function setCallerIdState(patch: Partial<CallerIdState>): void {
  if (patch.status !== undefined) write(KEYS.status, patch.status);
  if (patch.phone !== undefined) write(KEYS.phone, patch.phone);
  if (patch.fallback !== undefined) write(KEYS.fallback, patch.fallback);
  notify();
}

export function getSyncedPhone(): string | null {
  return read(KEYS.syncedPhone);
}

export function setSyncedPhone(phone: string | null): void {
  write(KEYS.syncedPhone, phone);
}

/** Forget everything, after the account is deleted. */
export function clearCallerIdState(): void {
  getDb()
    .delete(settings)
    .where(inArray(settings.key, [KEYS.status, KEYS.phone, KEYS.fallback, KEYS.syncedPhone]))
    .run();
  notify();
}

/**
 * Whether an in-app call may go out: the number is verified and is still the
 * profile number, or the server falls back to the shared number anyway.
 */
export function isCallerIdReady(profilePhone: string | null, state: CallerIdState = getCallerIdState()): boolean {
  if (state.fallback === "shared") return true;
  return state.status === "verified" && state.phone !== null && state.phone === profilePhone;
}
