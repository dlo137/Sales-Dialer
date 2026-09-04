/**
 * Timed trace logging, for working out where a slow or stuck flow spends its
 * time.
 *
 * Each step prints the gap since the previous one, so the expensive step is
 * read directly off the log rather than worked out from wall-clock stamps.
 *
 * Enabled in development, or anywhere EXPO_PUBLIC_DEBUG_LOGGING is "true".
 * Off in production builds, and off under the Node test runner, so traces in
 * shared parsing code stay out of test output.
 */

const enabled =
  process.env.EXPO_PUBLIC_DEBUG_LOGGING === "true" ||
  (typeof __DEV__ !== "undefined" && __DEV__);

export type Trace = (step: string, detail?: Record<string, unknown>) => void;

const noop: Trace = () => {};

export function startTrace(scope: string): Trace {
  if (!enabled) return noop;

  const began = Date.now();
  let previous = began;

  return (step, detail) => {
    const now = Date.now();
    const line = `[${scope}] ${step} +${now - previous}ms (${now - began}ms total)`;
    previous = now;
    console.log(detail ? `${line} ${JSON.stringify(detail)}` : line);
  };
}
