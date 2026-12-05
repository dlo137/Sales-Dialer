import { describe, expect, it } from "vitest";
import { PRO_ENTITLEMENT, planFromSubscriber } from "../supabase/functions/_shared/planRules";

const now = new Date("2026-12-05T12:00:00Z");
const withPro = (entitlement: Record<string, unknown>) => ({
  subscriber: { entitlements: { [PRO_ENTITLEMENT]: entitlement } },
});

describe("planFromSubscriber", () => {
  it("is pro while the entitlement is unexpired", () => {
    expect(planFromSubscriber(withPro({ expires_date: "2027-01-05T12:00:00Z" }), now)).toBe("pro");
  });

  it("is free once it has expired", () => {
    expect(planFromSubscriber(withPro({ expires_date: "2026-11-05T12:00:00Z" }), now)).toBe("free");
  });

  it("is pro in a billing grace period", () => {
    expect(
      planFromSubscriber(
        withPro({ expires_date: "2026-12-01T00:00:00Z", grace_period_expires_date: "2026-12-10T00:00:00Z" }),
        now,
      ),
    ).toBe("pro");
  });

  it("is pro for a lifetime purchase (explicit null expiry)", () => {
    expect(planFromSubscriber(withPro({ expires_date: null }), now)).toBe("pro");
  });

  it("is free without the entitlement, or with a record it can't read", () => {
    expect(planFromSubscriber({ subscriber: { entitlements: {} } }, now)).toBe("free");
    expect(planFromSubscriber({ subscriber: { entitlements: { other: { expires_date: null } } } }, now)).toBe("free");
    expect(planFromSubscriber(withPro({}), now)).toBe("free");
    expect(planFromSubscriber(withPro({ expires_date: "not a date" }), now)).toBe("free");
    expect(planFromSubscriber(null, now)).toBe("free");
  });
});
