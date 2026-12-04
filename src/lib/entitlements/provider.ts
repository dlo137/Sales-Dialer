/**
 * Where "is this user paying?" is answered.
 *
 * There is no store behind this yet: no StoreKit, no RevenueCat, no sign-in.
 * Everything that asks about the plan goes through this interface, so wiring a
 * real store in later means replacing `stubProvider` and nothing else.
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
  purchase(): Promise<PurchaseResult>;
  restore(): Promise<PurchaseResult>;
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
