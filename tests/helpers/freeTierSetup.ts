import { beforeEach } from "vitest";
import { setCachedEntitlement } from "@/lib/entitlements/freeTier";
import { updateSettings } from "@/services/settings";
import { __clearSecureStore } from "./expoSecureStoreStub";

/**
 * Every test runs as a paying user unless it says otherwise. The free plan's
 * limits would otherwise stop any test that places more than 25 calls or
 * creates a second list; `freeTier.test.ts` opts back in to the free plan.
 */
beforeEach(() => {
  __clearSecureStore();
  setCachedEntitlement(true);
  // The suite was written against two attempts per lead, the default before
  // new installs started on one; the queue and redial tests depend on it.
  updateSettings({ maxAttempts: 2 });
});
