import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { settings } from "@/db/schema";

/**
 * The user's own phone number, asked for on first launch and required.
 *
 * Kept in the settings table on the phone, and saved as the profile number on
 * the server by `@/services/callerId`, where it becomes the caller ID once
 * verified. This module stays local-only so the call rules can read it
 * without touching the network.
 */

const KEYS = { phone: "account.phone", onboarded: "account.onboarded" } as const;

const listeners = new Set<() => void>();
let version = 0;

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** For `useSyncExternalStore`: the number or the welcome step changed. */
export function subscribeAccount(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function accountVersion(): number {
  return version;
}

/*
 * Whether the server has been asked about the number yet. The sheet that asks
 * for it can't be dismissed, so it waits for this: a user whose number is on
 * their server profile (restored from there) must never see it. Held in
 * memory, so every launch asks again.
 */
let registrationChecked = false;
/** Set by the dev "ask again" button: don't restore the number from the server. */
let askAgain = false;

export function isRegistrationChecked(): boolean {
  return registrationChecked;
}

/** The server answered, or couldn't be asked: the phone's own record decides now. */
export function markRegistrationChecked(): void {
  if (registrationChecked) return;
  registrationChecked = true;
  notify();
}

/** Whether a number found on the server should fill in a missing one here. */
export function shouldRestoreFromServer(): boolean {
  return !askAgain;
}

function read(key: string): string | null {
  return getDb().select().from(settings).where(eq(settings.key, key)).get()?.value ?? null;
}

function write(key: string, value: string): void {
  const now = Math.floor(Date.now() / 1000);
  getDb()
    .insert(settings)
    .values({ key, value, updatedAt: now })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: now } })
    .run();
}

/** The registered number in E.164, or null when none was given. */
export function getRegisteredPhone(): string | null {
  return read(KEYS.phone) || null;
}

/** Whether the welcome step is behind the user: a number is required. */
export function hasFinishedWelcome(): boolean {
  return getRegisteredPhone() !== null;
}

/** Save the number (E.164, already validated) and finish the welcome step. */
export function registerPhone(e164: string): void {
  askAgain = false;
  write(KEYS.phone, e164);
  write(KEYS.onboarded, "1");
  notify();
}

/** Forget the number, after the account is deleted: the home screen asks again. */
export function forgetAccount(): void {
  getDb().delete(settings).where(inArray(settings.key, [KEYS.phone, KEYS.onboarded])).run();
  notify();
}

/** Development only: forget the number so the home screen asks for it again. */
export function resetWelcome(): void {
  if (typeof __DEV__ === "undefined" || !__DEV__) return;
  askAgain = true;
  forgetAccount();
}
