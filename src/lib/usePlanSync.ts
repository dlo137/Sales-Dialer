import { useSyncExternalStore } from "react";
import { versionedSnapshot } from "@/lib/versionedSnapshot";
import { getPlanSyncStatus, planSyncVersion, subscribePlanSync } from "@/services/plan";

const planSyncSnapshot = versionedSnapshot(planSyncVersion, getPlanSyncStatus);

/** Whether a plan change is being saved to the server profile, for Settings. */
export function usePlanSync() {
  return useSyncExternalStore(subscribePlanSync, planSyncSnapshot);
}
