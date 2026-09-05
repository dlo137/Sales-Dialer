/**
 * A step-by-step record of one call attempt.
 *
 * Placing a call crosses a token service, a native SDK, Twilio's servers and a
 * carrier, and when it fails the app usually learns only that it did. This
 * records each step as it happens, with the gap since the previous one, so the
 * stage that actually broke is read off the list rather than guessed at.
 *
 * Held in memory only: it is never written to the database and never leaves
 * the phone unless the user copies it deliberately.
 *
 * Nothing here may carry a credential. Callers pass a step name and small,
 * already-safe details — token *length*, never the token.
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
const MAX_STEPS = 60;

let steps: CallDiagnosticStep[] = [];
let startedAt = 0;
let previousAt = 0;
let recording = false;

type Listener = (steps: CallDiagnosticStep[]) => void;
const listeners = new Set<Listener>();

function publish(): void {
  const snapshot = [...steps];
  for (const listener of listeners) listener(snapshot);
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
  recording = true;
  recordCallStep("attempt started", { label });
}

export function endCallDiagnostics(): void {
  recording = false;
}

export function recordCallStep(step: string, detail?: Record<string, unknown>): void {
  if (!recording) return;

  const now = Date.now();
  steps.push({ at: now - startedAt, delta: now - previousAt, step, detail });
  previousAt = now;

  // Drop the oldest rather than the newest: the end of a call is where the
  // failure is.
  if (steps.length > MAX_STEPS) steps = steps.slice(-MAX_STEPS);
  publish();
}

export function getCallDiagnostics(): CallDiagnosticStep[] {
  return [...steps];
}

export function clearCallDiagnostics(): void {
  steps = [];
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
