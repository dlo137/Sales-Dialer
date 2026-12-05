import { useSyncExternalStore } from "react";
import { useAccount } from "@/lib/useAccount";
import { versionedSnapshot } from "@/lib/versionedSnapshot";
import { callerIdVersion, getCallerIdState, isCallerIdReady, subscribeCallerId } from "./state";

const callerIdSnapshot = versionedSnapshot(callerIdVersion, getCallerIdState);

/** The cached caller-ID state, re-rendering when it or the profile number changes. */
export function useCallerId() {
  const state = useSyncExternalStore(subscribeCallerId, callerIdSnapshot);
  const { phone } = useAccount();
  // A verification of an older number says nothing about the current one.
  const current = state.phone === phone;
  return {
    ...state,
    status: current ? state.status : "none",
    profilePhone: phone,
    ready: isCallerIdReady(phone, state),
  } as const;
}
