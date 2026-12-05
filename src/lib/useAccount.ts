import { useSyncExternalStore } from "react";
import { versionedSnapshot } from "@/lib/versionedSnapshot";
import {
  accountVersion,
  getRegisteredPhone,
  hasFinishedWelcome,
  isRegistrationChecked,
  subscribeAccount,
} from "@/services/account";

const accountSnapshot = versionedSnapshot(accountVersion, () => ({
  phone: getRegisteredPhone(),
  finishedWelcome: hasFinishedWelcome(),
  /** The server has been asked whether it already has the number. */
  registrationChecked: isRegistrationChecked(),
}));

/** The registered number and welcome state, re-rendering when either changes. */
export function useAccount() {
  return useSyncExternalStore(subscribeAccount, accountSnapshot);
}
