/**
 * Where "is this user paying?" is answered.
 *
 * Everything that asks about the plan goes through this interface. RevenueCat
 * (`revenuecat.ts`) installs itself at launch when the build has a key; until
 * then, and in tests, `stubProvider` answers. This file stays free of native
 * imports so the rules can be tested in Node.
 */

export type PurchaseResult =
  | { ok: true; pro: boolean }
  | { ok: false; code: "unavailable" | "cancelled" | "failed"; message: string };

export interface EntitlementProvider {
  readonly name: string;
  /**
   * Whether the user is Pro right now, or null when that cannot be told
   * (offline, store unreachable). Null never downgrades a cached Pro.
   */
  getStatus(): Promise<boolean | null>;
  /** Buy Pro. A store with its own paywall shows it here. */
  purchase(): Promise<PurchaseResult>;
  restore(): Promise<PurchaseResult>;
  /** True when `purchase()` brings its own paywall, so the app's screen is skipped. */
  readonly presentsPaywall?: boolean;
  /** Manage the subscription (cancel, refund, change plan), when the store offers it. */
  manage?(): Promise<void>;
  /**
   * Tie the store's customer to the server's user id, so the server can look
   * the plan up under the same id. Stores without accounts leave it out.
   */
  linkUser?(userId: string): Promise<void>;
}

const UNAVAILABLE: PurchaseResult = {
  ok: false,
  code: "unavailable",
  message: "Upgrading isn't available yet. It's coming in a future update.",
};

/** Stands in until a store is connected: knows nothing, sells nothing. */
export const stubProvider: EntitlementProvider = {
  name: "stub",
  getStatus: async () => null,
  purchase: async () => UNAVAILABLE,
  restore: async () => UNAVAILABLE,
};

let provider: EntitlementProvider = stubProvider;

export function getEntitlementProvider(): EntitlementProvider {
  return provider;
}

/** For a real store to install itself, and for tests. */
export function setEntitlementProvider(next: EntitlementProvider): void {
  provider = next;
}
