import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { settings } from "@/db/schema";
import { FREE_LIMITS, isProCached } from "@/lib/entitlements/freeTier";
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

/**
 * The ringback the dialer plays. "rap" is the old playlist, no longer offered
 * but still understood so the player code keeps compiling around it.
 */
export type RingbackSound =
  | "ring"
  | "us_ring"
  | "uk_ring"
  | "euro_ring"
  | "soft_pulse"
  | "chime"
  | "marimba"
  | "rap";

/** The ringbacks on offer, in the order the menu lists them. */
export const RINGBACK_CHOICES: readonly RingbackSound[] = [
  "ring",
  "us_ring",
  "uk_ring",
  "euro_ring",
  "soft_pulse",
  "chime",
  "marimba",
];

/** The range offered for how long a call may ring, in seconds. */
export const RING_DURATION_MIN = 1;
export const RING_DURATION_MAX = 45;

export type AppSettings = {
  /** The headline rule: never more than two automatic attempts. */
  maxAttempts: number;
  /** Seconds of countdown between calls in fast mode. */
  betweenCallDelay: number;
  /** Seconds an in-app call may ring before it is hung up as no answer. */
  ringDuration: number;
  dialingMode: "manual" | "fast";
  shuffleEnabled: boolean;
  /**
   * Give a share of picks to groups of leads the pickup estimate is still
   * unsure about, so the ranking keeps learning. See lib/dialing/model.ts.
   */
  explorationEnabled: boolean;
  /** Region used to normalize numbers that have no country code. */
  phoneRegion: string;
  /** Vibrate on call actions. */
  hapticsEnabled: boolean;
  /** Start every in-app call on the loudspeaker instead of the earpiece. */
  speakerByDefault: boolean;
  /** Record each step of a call attempt and show it on the dialer. */
  callDiagnostics: boolean;
  /** What the caller hears while waiting for someone to pick up. */
  ringbackSound: RingbackSound;
  /** Whether calls run inside the app or go out through the phone's dialer. */
  dialWith: DialWith;
};

export const DEFAULT_SETTINGS: AppSettings = {
  // Inside the free plan's limits, so a new user starts on settings they keep.
  maxAttempts: 1,
  betweenCallDelay: 5,
  ringDuration: 11,
  dialingMode: "fast",
  shuffleEnabled: false,
  explorationEnabled: true,
  phoneRegion: "US",
  hapticsEnabled: true,
  speakerByDefault: false,
  callDiagnostics: false,
  ringbackSound: "ring",
  dialWith: "app",
};

const KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[];

const BOOLEAN_KEYS: (keyof AppSettings)[] = [
  "shuffleEnabled",
  "explorationEnabled",
  "hapticsEnabled",
  "speakerByDefault",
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
    ringDuration: clamp(input.ringDuration, RING_DURATION_MIN, RING_DURATION_MAX, DEFAULT_SETTINGS.ringDuration),
    // Continuous mode is no longer offered; a saved choice of it becomes Fast.
    dialingMode: mode === "manual" ? "manual" : "fast",
    shuffleEnabled: Boolean(input.shuffleEnabled),
    explorationEnabled: Boolean(input.explorationEnabled),
    phoneRegion: /^[A-Z]{2}$/.test(region) ? region : DEFAULT_SETTINGS.phoneRegion,
    hapticsEnabled: Boolean(input.hapticsEnabled),
    speakerByDefault: Boolean(input.speakerByDefault),
    callDiagnostics: Boolean(input.callDiagnostics),
    // Anything not on the menu — the retired rap playlist included — falls back to the ring.
    ringbackSound: (RINGBACK_CHOICES as readonly string[]).includes(sound)
      ? (sound as RingbackSound)
      : DEFAULT_SETTINGS.ringbackSound,
    dialWith: dialWith === "phone" ? "phone" : DEFAULT_SETTINGS.dialWith,
  };
}

/**
 * The settings in force: the saved ones, held inside the free plan's limits
 * for a free user. The saved values are never overwritten, so upgrading brings
 * back exactly what was chosen.
 */
export function getSettings(): AppSettings {
  const stored = getStoredSettings();
  if (isProCached()) return stored;
  return {
    ...stored,
    maxAttempts: Math.min(stored.maxAttempts, FREE_LIMITS.maxAttemptsPerLead),
    betweenCallDelay: Math.min(
      Math.max(stored.betweenCallDelay, FREE_LIMITS.minCallDelay),
      FREE_LIMITS.maxCallDelay,
    ),
    ringDuration: Math.min(stored.ringDuration, FREE_LIMITS.maxRingDuration),
  };
}

/** The settings as saved, before any plan limit. */
export function getStoredSettings(): AppSettings {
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
  const next = sanitize({ ...getStoredSettings(), ...patch });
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
  // A session saved in the old continuous mode still counts down like fast.
  if (mode === "fast" || mode === "continuous") return config.betweenCallDelay;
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
