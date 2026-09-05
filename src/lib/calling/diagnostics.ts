import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { settings } from "@/db/schema";

/**
 * A step-by-step record of one call attempt.
 *
 * Placing a call crosses a token service, a native SDK, Twilio's servers and a
 * carrier, and when it fails the app usually learns only that it did. This
 * records each step as it happens, with the gap since the previous one, so the
 * stage that actually broke is read off the list rather than guessed at.
 *
 * Written through to the database on every step rather than kept in memory. A
 * hang or a crash mid-call is precisely the case worth diagnosing, and an
 * in-memory log dies with the process — taking the evidence with it. The last
 * attempt survives a restart and can be read from Settings.
 *
 * Nothing here may carry a credential. Callers pass a step name and small,
 * already-safe details — a token's *length*, never the token.
 */

export type CallDiagnosticStep = {
  /** Milliseconds since the attempt began. */
  at: number;
  /** Milliseconds since the previous step. */
  delta: number;
  step: string;
  detail?: Record<string, unknown>;
};

/** Steps kept for one attempt. A call cannot legitimately produce more. */
const MAX_STEPS = 80;

/** Row in the settings key-value table. `getSettings` ignores unknown keys. */
const STORAGE_KEY = "call_diagnostics_last";

let steps: CallDiagnosticStep[] = [];
let startedAt = 0;
let previousAt = 0;

type Listener = (steps: CallDiagnosticStep[]) => void;
const listeners = new Set<Listener>();

function publish(): void {
  const snapshot = [...steps];
  for (const listener of listeners) listener(snapshot);
}

/**
 * Write the log where it will outlive the process.
 *
 * Failures are swallowed: diagnostics must never be the reason a call fails.
 */
function persist(): void {
  try {
    const value = JSON.stringify(steps);
    const now = Math.floor(Date.now() / 1000);
    getDb()
      .insert(settings)
      .values({ key: STORAGE_KEY, value, updatedAt: now })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: now } })
      .run();
  } catch {
    // The in-memory copy is still correct for anyone watching live.
  }
}

/** The last attempt's log, including one that ended in a crash. */
export function loadPersistedCallDiagnostics(): CallDiagnosticStep[] {
  try {
    const row = getDb().select().from(settings).where(eq(settings.key, STORAGE_KEY)).get();
    if (!row) return [];
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? (parsed as CallDiagnosticStep[]) : [];
  } catch {
    return [];
  }
}

/** Watch the log as it fills. Returns an unsubscribe function. */
export function subscribeToCallDiagnostics(listener: Listener): () => void {
  listeners.add(listener);
  listener([...steps]);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Begin a fresh recording, discarding the previous attempt's.
 *
 * Only what the last attempt did is ever interesting, and keeping more would
 * make the panel a scroll-back rather than an answer.
 */
export function beginCallDiagnostics(label: string): void {
  steps = [];
  startedAt = Date.now();
  previousAt = startedAt;
  recordCallStep("CALL entered", { label });
}

export function recordCallStep(step: string, detail?: Record<string, unknown>): void {
  const now = Date.now();

  // A step arriving before any attempt began still belongs somewhere; start a
  // recording rather than dropping it. Dropping unstarted steps is what made
  // the panel empty for every call that did not begin on the dialer.
  if (startedAt === 0) {
    startedAt = now;
    previousAt = now;
  }

  steps.push({ at: now - startedAt, delta: now - previousAt, step, detail });
  previousAt = now;

  // Drop the oldest rather than the newest: the end of a call is where the
  // failure is.
  if (steps.length > MAX_STEPS) steps = steps.slice(-MAX_STEPS);

  persist();
  publish();
}

export function getCallDiagnostics(): CallDiagnosticStep[] {
  return [...steps];
}

export function clearCallDiagnostics(): void {
  steps = [];
  startedAt = 0;
  previousAt = 0;
  persist();
  publish();
}

/** One line per step, for the clipboard. */
export function formatCallDiagnostics(entries: CallDiagnosticStep[]): string {
  if (entries.length === 0) return "No call steps recorded.";
  return entries
    .map((entry) => {
      const detail = entry.detail ? ` ${JSON.stringify(entry.detail)}` : "";
      return `+${String(entry.delta).padStart(5)}ms  ${String(entry.at).padStart(6)}ms  ${entry.step}${detail}`;
    })
    .join("\n");
}
