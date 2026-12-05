/**
 * Product analytics, as the rest of the app sees it.
 *
 * Services call these functions; `@/lib/posthog` hands over the real client
 * once at startup. Keeping the SDK behind this seam means the services stay
 * plain TypeScript that the Node tests load without React Native, and that a
 * build with no PostHog keys simply records nothing.
 *
 * Analytics must never break or stall the app's own work, so every call is
 * fire-and-forget and swallows its own errors. Never pass phone numbers, names
 * or notes as properties: leads are other people's personal data.
 */

export type AnalyticsProperties = Record<string, string | number | boolean | null>;

export type AnalyticsClient = {
  capture(event: string, properties?: AnalyticsProperties): unknown;
  captureException(error: unknown, properties?: AnalyticsProperties): unknown;
  identify(distinctId: string, properties?: AnalyticsProperties): unknown;
  reset(): unknown;
};

let client: AnalyticsClient | null = null;

export function setAnalyticsClient(next: AnalyticsClient | null): void {
  client = next;
}

function safely(run: (c: AnalyticsClient) => unknown): void {
  if (!client) return;
  try {
    const result = run(client);
    if (result instanceof Promise) result.catch(() => undefined);
  } catch {
    // Analytics is best effort.
  }
}

export function track(event: string, properties?: AnalyticsProperties): void {
  safely((c) => c.capture(event, properties));
}

export function trackError(error: unknown, properties?: AnalyticsProperties): void {
  safely((c) => c.captureException(error, properties));
}

/** Tie this install's events to the Supabase user that owns the account. */
export function identifyUser(userId: string): void {
  safely((c) => c.identify(userId));
}

/** After the account is deleted: later events start a new anonymous person. */
export function resetAnalytics(): void {
  safely((c) => c.reset());
}
