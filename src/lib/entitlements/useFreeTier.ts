import { router } from "expo-router";
import { useSyncExternalStore } from "react";
import {
  FREE_LIMITS,
  freeCallsUsed,
  freeTierVersion,
  isProCached,
  subscribeFreeTier,
} from "./freeTier";

export type PaywallReason = "call_limit" | "list_limit" | "pro_setting" | "upgrade";

/** Open the paywall over whatever screen is showing. */
export function showPaywall(reason: PaywallReason): void {
  router.push({ pathname: "/paywall", params: { reason } });
}

/**
 * The plan as a screen should show it. Re-renders on a purchase, a restore,
 * a dev toggle, or a call being counted, so limits lift without a restart.
 */
export function useFreeTier() {
  useSyncExternalStore(subscribeFreeTier, freeTierVersion);
  const pro = isProCached();
  const callsUsed = pro ? 0 : freeCallsUsed();
  return {
    pro,
    maxCalls: FREE_LIMITS.maxCallAttempts,
    maxLists: FREE_LIMITS.maxLists,
    callsRemaining: pro ? Number.POSITIVE_INFINITY : Math.max(0, FREE_LIMITS.maxCallAttempts - callsUsed),
  };
}
