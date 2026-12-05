import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The SDKs are native; these stand-ins return whatever each test sets, so the
 * mapping from RevenueCat's answers to the app's plan can be checked in Node.
 */
const sdk = vi.hoisted(() => ({
  customerInfo: vi.fn(),
  restore: vi.fn(),
  paywall: vi.fn(),
  customerCenter: vi.fn(),
}));

vi.mock("react-native-purchases", () => ({
  default: {
    getCustomerInfo: sdk.customerInfo,
    restorePurchases: sdk.restore,
    configure: vi.fn(),
    setLogLevel: vi.fn(async () => undefined),
    addCustomerInfoUpdateListener: vi.fn(),
  },
  LOG_LEVEL: { DEBUG: "DEBUG", WARN: "WARN" },
  PURCHASES_ERROR_CODE: {
    PURCHASE_CANCELLED_ERROR: "1",
    NETWORK_ERROR: "10",
    PAYMENT_PENDING_ERROR: "20",
    OFFLINE_CONNECTION_ERROR: "35",
  },
}));

vi.mock("react-native-purchases-ui", () => ({
  default: { presentPaywall: sdk.paywall, presentCustomerCenter: sdk.customerCenter },
  PAYWALL_RESULT: {
    NOT_PRESENTED: "NOT_PRESENTED",
    ERROR: "ERROR",
    CANCELLED: "CANCELLED",
    PURCHASED: "PURCHASED",
    RESTORED: "RESTORED",
  },
}));

const { isProFrom, PRO_ENTITLEMENT, revenueCatProvider } = await import("@/lib/entitlements/revenuecat");

const pro = { entitlements: { active: { [PRO_ENTITLEMENT]: { isActive: true } }, all: {} } };
const free = { entitlements: { active: {}, all: {} } };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("RevenueCat provider", () => {
  it("is Pro only with the sales_dialer_pro entitlement active", () => {
    expect(isProFrom(pro as never)).toBe(true);
    expect(isProFrom(free as never)).toBe(false);
    expect(isProFrom({ entitlements: { active: { other: {} }, all: {} } } as never)).toBe(false);
  });

  it("answers unknown, not free, when the store can't be reached", async () => {
    sdk.customerInfo.mockResolvedValueOnce(pro);
    expect(await revenueCatProvider.getStatus()).toBe(true);
    sdk.customerInfo.mockRejectedValueOnce({ code: "10", message: "offline" });
    expect(await revenueCatProvider.getStatus()).toBeNull();
  });

  it("maps the paywall's outcome", async () => {
    sdk.paywall.mockResolvedValueOnce("PURCHASED");
    sdk.customerInfo.mockResolvedValueOnce(pro);
    expect(await revenueCatProvider.purchase()).toEqual({ ok: true, pro: true });

    sdk.paywall.mockResolvedValueOnce("CANCELLED");
    expect(await revenueCatProvider.purchase()).toMatchObject({ ok: false, code: "cancelled" });

    sdk.paywall.mockResolvedValueOnce("ERROR");
    expect(await revenueCatProvider.purchase()).toMatchObject({ ok: false, code: "cancelled" });
  });

  it("presents one paywall at a time", async () => {
    let close!: (value: string) => void;
    sdk.paywall.mockReturnValueOnce(new Promise((resolve) => (close = resolve)));
    const first = revenueCatProvider.purchase();
    expect(await revenueCatProvider.purchase()).toMatchObject({ ok: false, code: "cancelled" });
    close("CANCELLED");
    await first;
    expect(sdk.paywall).toHaveBeenCalledTimes(1);
  });

  it("restores, and explains store errors", async () => {
    sdk.restore.mockResolvedValueOnce(free);
    expect(await revenueCatProvider.restore()).toEqual({ ok: true, pro: false });
    sdk.restore.mockRejectedValueOnce({ code: "35", message: "x" });
    expect(await revenueCatProvider.restore()).toMatchObject({ ok: false, code: "failed", message: /offline/ });
    sdk.restore.mockRejectedValueOnce({ code: "1", message: "x" });
    expect(await revenueCatProvider.restore()).toMatchObject({ ok: false, code: "cancelled" });
  });
});
