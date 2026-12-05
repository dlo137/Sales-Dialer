import { router } from "expo-router";
import { useSyncExternalStore } from "react";
import { Alert } from "react-native";
import { track, trackError } from "@/lib/analytics";
import { versionedSnapshot } from "@/lib/versionedSnapshot";
import { syncPlanWithServer } from "@/services/plan";
import {
  FREE_LIMITS,
  freeCallsUsed,
  freeTierVersion,
  getDevPlan,
  isProCached,
  setCachedEntitlement,
  subscribeFreeTier,
} from "./freeTier";
import { getEntitlementProvider, type PurchaseResult } from "./provider";

export type PaywallReason = "call_limit" | "list_limit" | "pro_setting" | "upgrade";

/**
 * Open the paywall over whatever screen is showing: the store's own paywall
 * when it has one (RevenueCat), otherwise the app's placeholder screen.
 */
export function showPaywall(reason: PaywallReason): void {
  track("paywall_shown", { reason, store_paywall: getEntitlementProvider().presentsPaywall === true });
  if (getEntitlementProvider().presentsPaywall) {
    void runPurchase("buy");
    return;
  }
  router.push({ pathname: "/paywall", params: { reason } });
}

/**
 * Buy or restore through the store, and tell the user how it went. A purchase
 * lifts every limit at once: the screens listening re-render. Resolves true
 * when the user is Pro afterwards.
 */
export async function runPurchase(kind: "buy" | "restore"): Promise<boolean> {
  let result: PurchaseResult;
  try {
    const provider = getEntitlementProvider();
    result = kind === "buy" ? await provider.purchase() : await provider.restore();
  } catch (error) {
    trackError(error, { where: "purchase", kind });
    result = { ok: false, code: "failed", message: "Something went wrong. Please try again." };
  }

  if (!result.ok) {
    track("purchase_failed", { kind, code: result.code });
    if (result.code !== "cancelled") Alert.alert(kind === "buy" ? "Upgrade" : "Restore", result.message);
    return false;
  }
  setCachedEntitlement(result.pro);
  track(kind === "buy" ? "purchase_completed" : "purchase_restored", { pro: result.pro });
  // Save it on the server profile too; Settings shows "Saving…" then "Saved".
  void syncPlanWithServer({ announce: true });
  if (!result.pro) {
    if (kind === "restore") {
      Alert.alert("Nothing to restore", "No active Pro subscription was found for this store account.");
    } else {
      Alert.alert("Almost there", "Your purchase went through but Pro isn't active yet. Try Restore in a moment.");
    }
  }
  return result.pro;
}

/** Cancel, refund or change plan, where the store offers a screen for it. */
export function canManageSubscription(): boolean {
  return getEntitlementProvider().manage !== undefined;
}

export async function manageSubscription(): Promise<void> {
  try {
    await getEntitlementProvider().manage?.();
  } catch {
    Alert.alert("Manage subscription", "Couldn't open subscription settings. Please try again.");
    return;
  }
  // A cancellation made there is saved on the server profile as well.
  void syncPlanWithServer({ announce: true });
}

const planSnapshot = versionedSnapshot(freeTierVersion, () => {
  const pro = isProCached();
  return { pro, callsUsed: pro ? 0 : freeCallsUsed(), devPlan: getDevPlan() };
});

/**
 * The plan as a screen should show it. Re-renders on a purchase, a restore,
 * a dev toggle, or a call being counted, so limits lift without a restart.
 */
export function useFreeTier() {
  const { pro, callsUsed, devPlan } = useSyncExternalStore(subscribeFreeTier, planSnapshot);
  return {
    pro,
    /** The dev-menu override, or null; always null outside development builds. */
    devPlan,
    maxCalls: FREE_LIMITS.maxCallAttempts,
    maxLists: FREE_LIMITS.maxLists,
    callsRemaining: pro ? Number.POSITIVE_INFINITY : Math.max(0, FREE_LIMITS.maxCallAttempts - callsUsed),
  };
}
