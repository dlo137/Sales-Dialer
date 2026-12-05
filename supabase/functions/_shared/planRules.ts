/**
 * What RevenueCat's subscriber record means for the plan. Kept free of Deno
 * and network code so the rule can be tested in Node.
 */

/** The entitlement both products grant, as set up in the RevenueCat dashboard. */
export const PRO_ENTITLEMENT = "sales_dialer_pro";

export type Plan = "free" | "pro";

type Entitlement = {
  expires_date?: string | null;
  grace_period_expires_date?: string | null;
};

const isFuture = (value: unknown, now: Date) =>
  typeof value === "string" && Number.isFinite(Date.parse(value)) && Date.parse(value) > now.getTime();

/**
 * Pro while the entitlement is unexpired: a lifetime purchase (an explicit
 * null expiry), an active period, or a billing grace period. Anything
 * missing or unreadable is free.
 */
export function planFromSubscriber(body: unknown, now: Date): Plan {
  const entitlements = (body as { subscriber?: { entitlements?: Record<string, unknown> } } | null)?.subscriber
    ?.entitlements;
  const entitlement = entitlements?.[PRO_ENTITLEMENT];
  if (!entitlement || typeof entitlement !== "object") return "free";
  const { expires_date, grace_period_expires_date } = entitlement as Entitlement;
  if (expires_date === null) return "pro";
  return isFuture(expires_date, now) || isFuture(grace_period_expires_date, now) ? "pro" : "free";
}
