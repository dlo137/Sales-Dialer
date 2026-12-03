import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { settings } from "@/db/schema";
import { DEFAULT_MAX_ATTEMPTS } from "@/lib/dialing/rules";
import { setDefaultPhoneRegion } from "@/lib/phone";

/**
 * Settings live in a key/value table — a single-user app on a single phone
 * needs nothing more. Reads and writes go through this typed façade so the rest
 * of the app never touches raw strings.
 */

/**
 * Where a call is placed.
 *
 * "app" keeps the call inside the app over Twilio, which is what records
 * ringing, answering and hang-ups. "phone" hands the number to the phone's own
 * dialer instead: the call leaves the app, so nothing about it can be
 * observed, and the outcome is recorded by hand on return.
 */
export type DialWith = "app" | "phone";

/** The ringback the dialer plays: the plain tone, or the rap playlist. */
export type RingbackSound = "ring" | "rap";

export type AppSettings = {
  /** The headline rule: never more than two automatic attempts. */
  maxAttempts: number;
  /** Seconds of countdown between calls in continuous mode. */
  betweenCallDelay: number;
  dialingMode: "manual" | "continuous" | "fast";
  shuffleEnabled: boolean;
  /**
   * Give a share of picks to groups of leads the pickup estimate is still
   * unsure about, so the ranking keeps learning. See lib/dialing/model.ts.
   */
  explorationEnabled: boolean;
  fastModeDelay: number;
  /** Region used to normalize numbers that have no country code. */
  phoneRegion: string;
  /** Vibrate on call actions. */
  hapticsEnabled: boolean;
  /** Record each step of a call attempt and show it on the dialer. */
  callDiagnostics: boolean;
  /** What the caller hears while waiting for someone to pick up. */
  ringbackSound: RingbackSound;
  /** Whether calls run inside the app or go out through the phone's dialer. */
  dialWith: DialWith;
};

export const DEFAULT_SETTINGS: AppSettings = {
  maxAttempts: DEFAULT_MAX_ATTEMPTS,
  betweenCallDelay: 2,
  dialingMode: "fast",
  shuffleEnabled: false,
  explorationEnabled: true,
  fastModeDelay: 1,
  phoneRegion: "US",
  hapticsEnabled: true,
  callDiagnostics: false,
  ringbackSound: "ring",
  dialWith: "app",
};

const KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[];

const BOOLEAN_KEYS: (keyof AppSettings)[] = [
  "shuffleEnabled",
  "explorationEnabled",
  "hapticsEnabled",
  "callDiagnostics",
];
const STRING_KEYS: (keyof AppSettings)[] = [
  "dialingMode",
  "phoneRegion",
  "ringbackSound",
  "dialWith",
];

function toStorage(value: unknown): string {
  return typeof value === "boolean" ? (value ? "1" : "0") : String(value);
}

function fromStorage(key: keyof AppSettings, value: string): unknown {
  if (BOOLEAN_KEYS.includes(key)) return value === "1" || value === "true";
  if (STRING_KEYS.includes(key)) return value;
  const num = Number(value);
  return Number.isFinite(num) ? num : DEFAULT_SETTINGS[key];
}

/** Clamp anything a corrupt row or a bad edit could put out of range. */
function sanitize(input: Record<string, unknown>): AppSettings {
  const clamp = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };

  const mode = String(input.dialingMode);
  const region = String(input.phoneRegion ?? "US").toUpperCase();
  const sound = String(input.ringbackSound);
  const dialWith = String(input.dialWith);

  return {
    maxAttempts: clamp(input.maxAttempts, 1, 5, DEFAULT_SETTINGS.maxAttempts),
    betweenCallDelay: clamp(input.betweenCallDelay, 0, 300, DEFAULT_SETTINGS.betweenCallDelay),
    dialingMode:
      mode === "continuous" || mode === "fast" || mode === "manual"
        ? (mode as AppSettings["dialingMode"])
        : DEFAULT_SETTINGS.dialingMode,
    shuffleEnabled: Boolean(input.shuffleEnabled),
    explorationEnabled: Boolean(input.explorationEnabled),
    fastModeDelay: clamp(input.fastModeDelay, 0, 60, DEFAULT_SETTINGS.fastModeDelay),
    phoneRegion: /^[A-Z]{2}$/.test(region) ? region : DEFAULT_SETTINGS.phoneRegion,
    hapticsEnabled: Boolean(input.hapticsEnabled),
    callDiagnostics: Boolean(input.callDiagnostics),
    // The rap playlist is no longer offered, so a saved choice of it falls back to the ring.
    ringbackSound: sound === "ring" ? "ring" : DEFAULT_SETTINGS.ringbackSound,
    dialWith: dialWith === "phone" ? "phone" : DEFAULT_SETTINGS.dialWith,
  };
}

export function getSettings(): AppSettings {
  const rows = getDb()
    .select()
    .from(settings)
    .where(inArray(settings.key, KEYS as string[]))
    .all();

  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    const key = row.key as keyof AppSettings;
    if (KEYS.includes(key)) merged[key] = fromStorage(key, row.value);
  }

  return sanitize(merged);
}

export function updateSettings(patch: Partial<AppSettings>): AppSettings {
  const db = getDb();
  const next = sanitize({ ...getSettings(), ...patch });
  const now = Math.floor(Date.now() / 1000);

  for (const key of KEYS) {
    db.insert(settings)
      .values({ key, value: toStorage(next[key]), updatedAt: now })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: toStorage(next[key]), updatedAt: now },
      })
      .run();
  }

  setDefaultPhoneRegion(next.phoneRegion);
  return next;
}

/** Called once at startup so phone parsing matches the stored region. */
export function initSettings(): AppSettings {
  const current = getSettings();
  setDefaultPhoneRegion(current.phoneRegion);
  return current;
}

/** Countdown length for the active dialing mode, in seconds. */
export function delayForMode(config: AppSettings, mode: string): number {
  if (mode === "fast") return config.fastModeDelay;
  if (mode === "continuous") return config.betweenCallDelay;
  return 0;
}

/* ---------------------------------------------- import filter memory --- */

/**
 * The column last filtered on when importing into a list, so the filter sheet
 * can start there next time. Kept beside the settings rather than in them: it
 * is remembered, not configured, and there is one per list.
 */
function filterColumnKey(listId: number | null): string {
  return `importFilterColumn:${listId ?? "new"}`;
}

export function getLastFilterColumn(listId: number | null): string | null {
  const row = getDb().select().from(settings).where(eq(settings.key, filterColumnKey(listId))).get();
  return row?.value || null;
}

export function setLastFilterColumn(listId: number | null, column: string): void {
  const key = filterColumnKey(listId);
  const now = Math.floor(Date.now() / 1000);
  getDb()
    .insert(settings)
    .values({ key, value: column, updatedAt: now })
    .onConflictDoUpdate({ target: settings.key, set: { value: column, updatedAt: now } })
    .run();
}
