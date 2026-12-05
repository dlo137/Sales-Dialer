import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setAnalyticsClient, type AnalyticsProperties } from "@/lib/analytics";
import { planOf, trackPaywall } from "@/lib/entitlements/paywallAnalytics";

type Sent = { event: string; properties?: AnalyticsProperties };
let sent: Sent[] = [];

beforeEach(() => {
  sent = [];
  setAnalyticsClient({
    capture: (event, properties) => sent.push({ event, properties }),
    captureException: () => undefined,
    identify: () => undefined,
    reset: () => undefined,
  });
});
afterEach(() => setAnalyticsClient(null));

const tap = (packageId: string, defaultId = "$rc_annual") =>
  ({
    timestamp: 0,
    session_id: "s",
    offering_id: "default",
    paywall_revision: 1,
    component_type: "package",
    component_value: packageId,
    resulting_package_id: packageId,
    default_package_id: defaultId,
  }) as const;

 
const pkg = (identifier: string) => ({ packageBeingPurchased: { identifier, packageType: "CUSTOM" } as any });

describe("planOf", () => {
  it("reads RevenueCat's and our own ids", () => {
    expect(planOf("$rc_monthly")).toBe("monthly");
    expect(planOf("$rc_annual")).toBe("yearly");
    expect(planOf("yearly")).toBe("yearly");
    expect(planOf("monthly")).toBe("monthly");
    expect(planOf("$rc_lifetime")).toBe("other");
    expect(planOf(undefined)).toBeNull();
  });
});

describe("trackPaywall", () => {
  it("records card taps, a purchase and the close", () => {
    const t = trackPaywall();
    t.callbacks.onInteraction?.(tap("$rc_monthly"));
    t.callbacks.onInteraction?.(tap("$rc_monthly")); // same card again: nothing new
    t.callbacks.onInteraction?.(tap("$rc_annual"));
    t.callbacks.onPurchaseStarted?.(pkg("$rc_annual"));
     
    t.callbacks.onPurchaseCompleted?.({} as any);
    t.finish("PURCHASED");

    expect(sent.map((s) => s.event)).toEqual([
      "paywall_plan_selected",
      "paywall_plan_selected",
      "paywall_purchase_started",
      "paywall_purchase_completed",
      "paywall_closed",
    ]);
    expect(sent[0].properties).toMatchObject({ plan: "monthly", default_plan: "yearly", card_taps: 1 });
    expect(sent[1].properties).toMatchObject({ plan: "yearly", card_taps: 2 });
    expect(sent[3].properties).toMatchObject({ plan: "yearly" });
    expect(sent[4].properties).toMatchObject({ purchased: true, plan: "yearly", tried_to_buy: true });
  });

  it("records an exit after backing out of the store sheet", () => {
    const t = trackPaywall();
    t.callbacks.onInteraction?.(tap("$rc_monthly"));
    t.callbacks.onPurchaseStarted?.(pkg("$rc_monthly"));
    t.callbacks.onPurchaseCancelled?.();
    t.finish("CANCELLED");
    t.finish("CANCELLED"); // only once

    expect(sent.map((s) => s.event)).toEqual([
      "paywall_plan_selected",
      "paywall_purchase_started",
      "paywall_purchase_cancelled",
      "paywall_closed",
    ]);
    expect(sent[3].properties).toMatchObject({
      result: "CANCELLED",
      purchased: false,
      plan: "monthly",
      tried_to_buy: true,
      card_taps: 1,
    });
  });

  it("records a close with no taps at all", () => {
    const t = trackPaywall();
    t.finish("CANCELLED");
    expect(sent).toEqual([
      {
        event: "paywall_closed",
        properties: { result: "CANCELLED", purchased: false, plan: null, card_taps: 0, tried_to_buy: false },
      },
    ]);
  });
});
