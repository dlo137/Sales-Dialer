import { Platform } from "react-native";
import Purchases, {
  LOG_LEVEL,
  PURCHASES_ERROR_CODE,
  type CustomerInfo,
  type PurchasesError,
} from "react-native-purchases";
import RevenueCatUI, { PAYWALL_RESULT } from "react-native-purchases-ui";
import { refreshEntitlement, setCachedEntitlement } from "./freeTier";
import { trackPaywall } from "./paywallAnalytics";
import { setEntitlementProvider, type EntitlementProvider, type PurchaseResult } from "./provider";

/**
 * The real store, through RevenueCat.
 *
 * RevenueCat owns the products, prices and paywall: they are set up in its
 * dashboard (products `monthly` and `yearly`, both granting the
 * `sales_dialer_pro` entitlement, in the current offering), so nothing here
 * names a product. This file only answers "is the user Pro?", shows the
 * dashboard's paywall, restores and opens Customer Center.
 *
 * There is no sign-in the user sees. RevenueCat starts with an id of its own
 * for this install, then `linkUser` logs it in as the (anonymous) Supabase
 * user, so the server's plan-sync function can look the plan up by that id.
 * Restore brings a purchase back after a reinstall.
 */

export const PRO_ENTITLEMENT = "sales_dialer_pro";

/**
 * The SDK key for this build, or null when the store should stay off.
 *
 * Development builds use the Test Store key when one is set: purchases there
 * are simulated, no App Store account needed. A Test Store key must never
 * ship, so store builds read only the platform's own key.
 *
 * `process.env.EXPO_PUBLIC_*` must be written out in full: Expo inlines them
 * by matching the literal expression.
 */
export function revenueCatApiKey(): string | null {
  const test = process.env.EXPO_PUBLIC_REVENUECAT_TEST_API_KEY;
  if (__DEV__ && test) return test;
  const key =
    Platform.OS === "ios"
      ? process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY
      : Platform.OS === "android"
        ? process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY
        : undefined;
  return key || null;
}

export function isProFrom(info: CustomerInfo): boolean {
  return info.entitlements.active[PRO_ENTITLEMENT] !== undefined;
}

function isPurchasesError(error: unknown): error is PurchasesError {
  return typeof error === "object" && error !== null && "code" in error && "message" in error;
}

/** A thrown SDK error, as the paywall screens report it. */
export function purchaseFailure(error: unknown): PurchaseResult {
  if (!isPurchasesError(error)) {
    return { ok: false, code: "failed", message: "Something went wrong. Please try again." };
  }
  switch (error.code) {
    case PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR:
      return { ok: false, code: "cancelled", message: "" };
    case PURCHASES_ERROR_CODE.NETWORK_ERROR:
    case PURCHASES_ERROR_CODE.OFFLINE_CONNECTION_ERROR:
      return { ok: false, code: "failed", message: "You appear to be offline. Connect and try again." };
    case PURCHASES_ERROR_CODE.PAYMENT_PENDING_ERROR:
      return {
        ok: false,
        code: "failed",
        message: "Your payment is pending approval. Pro unlocks as soon as it goes through.",
      };
    default:
      return { ok: false, code: "failed", message: error.message || "The store couldn't complete that." };
  }
}

/** The customer's plan right after the store says something changed. */
async function proAfterChange(): Promise<boolean> {
  return isProFrom(await Purchases.getCustomerInfo());
}

/** One paywall at a time: two quick taps must not stack two sheets. */
let presenting = false;

export const revenueCatProvider: EntitlementProvider = {
  name: "revenuecat",
  presentsPaywall: true,

  async getStatus() {
    try {
      return isProFrom(await Purchases.getCustomerInfo());
    } catch {
      // Unknown, not "free": a Pro user offline stays Pro.
      return null;
    }
  },

  async purchase() {
    if (presenting) return { ok: false, code: "cancelled", message: "" };
    presenting = true;
    const tracking = trackPaywall();
    try {
      const result = await RevenueCatUI.presentPaywall({ displayCloseButton: true, callbacks: tracking.callbacks });
      tracking.finish(result);
      switch (result) {
        case PAYWALL_RESULT.PURCHASED:
        case PAYWALL_RESULT.RESTORED:
          return { ok: true, pro: await proAfterChange() };
        default:
          // Closed, or failed: the paywall shows the store's errors itself.
          return { ok: false, code: "cancelled", message: "" };
      }
    } catch (error) {
      tracking.finish("error");
      return purchaseFailure(error);
    } finally {
      presenting = false;
    }
  },

  async restore() {
    try {
      return { ok: true, pro: isProFrom(await Purchases.restorePurchases()) };
    } catch (error) {
      return purchaseFailure(error);
    }
  },

  async linkUser(userId) {
    // An anonymous customer's purchases carry over to the id it logs in as.
    const { customerInfo } = await Purchases.logIn(userId);
    setCachedEntitlement(isProFrom(customerInfo));
  },

  async manage() {
    try {
      await RevenueCatUI.presentCustomerCenter();
    } finally {
      // A cancellation or refund made there shows up on the next answer.
      await refreshEntitlement();
    }
  },
};

let configured = false;

const onCustomerInfo = (info: CustomerInfo) => setCachedEntitlement(isProFrom(info));

/**
 * Start RevenueCat and make it the plan's source. Call once the database is
 * open: the first answer is written to it. Without a key (web, or a store
 * build whose key isn't set) the stub stays, and nothing is for sale.
 */
export function configureRevenueCat(): boolean {
  if (configured) return true;
  const apiKey = revenueCatApiKey();
  if (!apiKey) return false;
  try {
    void Purchases.setLogLevel(__DEV__ ? LOG_LEVEL.DEBUG : LOG_LEVEL.WARN);
    Purchases.configure({ apiKey });
    // Renewals, expiries, refunds and purchases made in another app session
    // arrive here, so a lapsed subscription locks again without a restart.
    Purchases.addCustomerInfoUpdateListener(onCustomerInfo);
    setEntitlementProvider(revenueCatProvider);
    configured = true;
  } catch {
    // A native module missing from this build: keep the stub.
  }
  return configured;
}
