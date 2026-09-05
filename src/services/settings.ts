import { inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { settings } from "@/db/schema";
import { DEFAULT_MAX_ATTEMPTS } from "@/lib/dialing/rules";
import { setDefaultPhoneRegion } from "@/lib/phone";

/**
 * Settings live in a key/value table — a single-user app on a single phone
 * needs nothing more. Reads and writes go through this typed façade so the rest
 * of the app never touches raw strings.
 */

export type AppSettings = {
  /** The headline rule: never more than two automatic attempts. */
  maxAttempts: number;
  /** Seconds of countdown between calls in continuous mode. */
  betweenCallDelay: number;
  /** Seconds before an unanswered lead may be retried. */
  retryDelay: number;
  dialingMode: "manual" | "continuous" | "fast";
  shuffleEnabled: boolean;
  fastModeDelay: number;
  /** Region used to normalize numbers that have no country code. */
  phoneRegion: string;
  /** Vibrate on call actions. */
  hapticsEnabled: boolean;
  /** Record each step of a call attempt and show it on the dialer. */
  callDiagnostics: boolean;
};

export const DEFAULT_SETTINGS: AppSettings = {
  maxAttempts: DEFAULT_MAX_ATTEMPTS,
  betweenCallDelay: 5,
  retryDelay: 900,
  dialingMode: "manual",
  shuffleEnabled: false,
  fastModeDelay: 2,
  phoneRegion: "US",
  hapticsEnabled: true,
  callDiagnostics: false,
};

const KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[];

const BOOLEAN_KEYS: (keyof AppSettings)[] = ["shuffleEnabled", "hapticsEnabled", "callDiagnostics"];
const STRING_KEYS: (keyof AppSettings)[] = ["dialingMode", "phoneRegion"];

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

  return {
    maxAttempts: clamp(input.maxAttempts, 1, 5, DEFAULT_SETTINGS.maxAttempts),
    betweenCallDelay: clamp(input.betweenCallDelay, 0, 300, DEFAULT_SETTINGS.betweenCallDelay),
    retryDelay: clamp(input.retryDelay, 0, 86_400, DEFAULT_SETTINGS.retryDelay),
    dialingMode:
      mode === "continuous" || mode === "fast" || mode === "manual"
        ? (mode as AppSettings["dialingMode"])
        : DEFAULT_SETTINGS.dialingMode,
    shuffleEnabled: Boolean(input.shuffleEnabled),
    fastModeDelay: clamp(input.fastModeDelay, 0, 60, DEFAULT_SETTINGS.fastModeDelay),
    phoneRegion: /^[A-Z]{2}$/.test(region) ? region : DEFAULT_SETTINGS.phoneRegion,
    hapticsEnabled: Boolean(input.hapticsEnabled),
    callDiagnostics: Boolean(input.callDiagnostics),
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
