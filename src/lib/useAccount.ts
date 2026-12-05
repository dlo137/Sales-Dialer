import { useSyncExternalStore } from "react";
import { accountVersion, getRegisteredPhone, hasFinishedWelcome, subscribeAccount } from "@/services/account";

/** The registered number and welcome state, re-rendering when either changes. */
export function useAccount() {
  useSyncExternalStore(subscribeAccount, accountVersion);
  return { phone: getRegisteredPhone(), finishedWelcome: hasFinishedWelcome() };
}
