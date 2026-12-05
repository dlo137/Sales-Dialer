import { setCachedEntitlement } from "@/lib/entitlements/freeTier";
import { getEntitlementProvider } from "@/lib/entitlements/provider";
import { ensureSession, isSupabaseConfigured } from "@/lib/supabase";
import { callFunction, type FunctionResult } from "@/services/serverFunctions";

/**
 * The plan on the user's server profile.
 *
 * The phone asks the store (RevenueCat) directly, which is what unlocks the
 * app. The server keeps its own copy on `profiles.plan`, written only by the
 * plan-sync function after it checks RevenueCat itself. This keeps the two in
 * step: after a purchase, a restore or a visit to the subscription screen,
 * and whenever Realtime says the profile changed.
 */

export type Plan = "free" | "pro";

/** What Settings shows under the plan while a change is being saved. */
export type PlanSyncStatus = "idle" | "saving" | "saved" | "failed";

/* -------------------------------------------------------- listeners --- */

const listeners = new Set<() => void>();
let version = 0;
let status: PlanSyncStatus = "idle";
let savedTimer: ReturnType<typeof setTimeout> | null = null;

function setStatus(next: PlanSyncStatus): void {
  if (savedTimer) clearTimeout(savedTimer);
  savedTimer = null;
  status = next;
  version += 1;
  for (const listener of listeners) listener();
  // "Saved" is a confirmation, not a state: it fades back after a moment.
  if (next === "saved") savedTimer = setTimeout(() => setStatus("idle"), 2500);
}

export function subscribePlanSync(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function planSyncVersion(): number {
  return version;
}

export function getPlanSyncStatus(): PlanSyncStatus {
  return status;
}

/* ------------------------------------------------------------- sync --- */

let linkedUserId: string | null = null;
let inFlight: Promise<FunctionResult<{ plan: Plan }>> | null = null;

/** Log the store in as the server's user, once per user. */
async function linkStoreUser(): Promise<void> {
  const userId = await ensureSession();
  if (linkedUserId === userId) return;
  await getEntitlementProvider().linkUser?.(userId);
  linkedUserId = userId;
}

async function sync(): Promise<FunctionResult<{ plan: Plan }>> {
  try {
    await linkStoreUser();
  } catch {
    return { ok: false, code: "store_link_failed", message: "Couldn't reach the store. Try again in a moment." };
  }
  const result = await callFunction<{ plan: Plan }>("plan-sync");
  // The server's answer is RevenueCat's, checked with the secret key.
  if (result.ok) setCachedEntitlement(result.data.plan === "pro");
  return result;
}

/**
 * Have the server check the store and save the plan on the profile. With
 * `announce`, Settings shows "Saving…" and then "Saved" or the failure; quiet
 * checks (launch, Realtime) show nothing. Calls that overlap share one request.
 */
export async function syncPlanWithServer(options: { announce?: boolean } = {}): Promise<FunctionResult<{ plan: Plan }>> {
  if (!isSupabaseConfigured()) {
    return { ok: false, code: "not_configured", message: "The server isn't configured." };
  }
  if (options.announce) setStatus("saving");
  inFlight ??= sync().finally(() => {
    inFlight = null;
  });
  const result = await inFlight;
  if (options.announce) setStatus(result.ok ? "saved" : "failed");
  return result;
}

