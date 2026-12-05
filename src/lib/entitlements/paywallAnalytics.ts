import type { PaywallCallbacks } from "react-native-purchases-ui";
import { track, type AnalyticsProperties } from "@/lib/analytics";

/**
 * The paywall funnel, from RevenueCat's paywall callbacks.
 *
 * `paywall_shown` is sent when the app opens the paywall (`showPaywall`).
 * While it is up, this sends one event per step a person takes in it:
 *
 * - `paywall_plan_selected`: tapped the monthly or yearly price card
 * - `paywall_purchase_started`: tapped buy; the store's sheet opens
 * - `paywall_purchase_cancelled` / `paywall_purchase_failed`: backed out of the
 *   store's sheet, or the store refused
 * - `paywall_purchase_completed`: bought
 * - `paywall_closed`: left the paywall, with `purchased` false for an exit
 *
 * Every event carries `plan` ("monthly", "yearly" or "other") so a funnel can
 * be broken down by price card.
 *
 * Only types come from the RevenueCat SDK, so this runs in the Node tests.
 */

export type PaywallPlan = "monthly" | "yearly" | "other";

/** The plan a package or product id stands for: RevenueCat's `$rc_monthly` / `$rc_annual`, or our `monthly` / `yearly`. */
export function planOf(id: string | null | undefined): PaywallPlan | null {
  if (!id) return null;
  const lower = id.toLowerCase();
  if (lower.includes("annual") || lower.includes("year")) return "yearly";
  if (lower.includes("month")) return "monthly";
  return "other";
}

export type PaywallTracking = {
  callbacks: PaywallCallbacks;
  /** Call once with how the paywall ended (RevenueCat's PAYWALL_RESULT, or "error"). */
  finish(result: string): void;
};

export function trackPaywall(): PaywallTracking {
  /** The price card most recently tapped. */
  let selected: PaywallPlan | null = null;
  /** The card the paywall opened with, as RevenueCat reports it with the first tap. */
  let defaultPlan: PaywallPlan | null = null;
  let cardTaps = 0;
  /** The plan of the last purchase attempt. */
  let attempted: PaywallPlan | null = null;
  let purchased = false;
  let finished = false;

  const send = (event: string, properties: AnalyticsProperties = {}) => track(event, properties);

  const callbacks: PaywallCallbacks = {
    onInteraction(event) {
      if (event.component_type !== "package") return;
      defaultPlan ??= planOf(event.default_package_id ?? event.default_product_id);
      const plan = planOf(
        event.resulting_package_id ??
          event.destination_package_id ??
          event.resulting_product_id ??
          event.destination_product_id ??
          event.component_value,
      );
      // Tapping the card that's already selected changes nothing.
      if (!plan || plan === selected) return;
      selected = plan;
      cardTaps += 1;
      send("paywall_plan_selected", { plan, default_plan: defaultPlan, card_taps: cardTaps });
    },
    onPurchaseStarted({ packageBeingPurchased }) {
      attempted =
        planOf(packageBeingPurchased.identifier) ??
        planOf(packageBeingPurchased.packageType) ??
        planOf(packageBeingPurchased.product?.identifier);
      send("paywall_purchase_started", { plan: attempted });
    },
    onPurchaseCompleted() {
      purchased = true;
      send("paywall_purchase_completed", { plan: attempted });
    },
    onPurchaseCancelled() {
      send("paywall_purchase_cancelled", { plan: attempted });
    },
    onPurchaseError({ error }) {
      send("paywall_purchase_failed", { plan: attempted, code: String(error.code) });
    },
    onRestoreCompleted() {
      send("paywall_restored");
    },
  };

  return {
    callbacks,
    finish(result) {
      if (finished) return;
      finished = true;
      send("paywall_closed", {
        result,
        purchased,
        // The card on screen when they left: the one they tapped last, else the one it opened with.
        plan: selected ?? defaultPlan,
        card_taps: cardTaps,
        tried_to_buy: attempted !== null,
      });
    },
  };
}
