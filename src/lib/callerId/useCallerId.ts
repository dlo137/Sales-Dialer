import { useSyncExternalStore } from "react";
import { useAccount } from "@/lib/useAccount";
import { callerIdVersion, getCallerIdState, isCallerIdReady, subscribeCallerId } from "./state";

/** The cached caller-ID state, re-rendering when it or the profile number changes. */
export function useCallerId() {
  useSyncExternalStore(subscribeCallerId, callerIdVersion);
  const { phone } = useAccount();
  const state = getCallerIdState();
  // A verification of an older number says nothing about the current one.
  const current = state.phone === phone;
  return {
    ...state,
    status: current ? state.status : "none",
    profilePhone: phone,
    ready: isCallerIdReady(phone, state),
  } as const;
}
