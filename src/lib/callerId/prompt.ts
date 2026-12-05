import { router } from "expo-router";
import { Alert } from "react-native";
import { getCallProvider } from "@/lib/calling";
import { getRegisteredPhone } from "@/services/account";
import { getCallerIdState, isCallerIdReady } from "./state";

/**
 * Before any call or dialing session: offer to verify the caller ID instead
 * of dialing. Mirrors the server's rule, so the user hears about it here
 * rather than from a refused call.
 */
export function promptCallerIdVerification(): void {
  Alert.alert(
    "Verify your caller ID",
    "Calls show your own number to leads. Verify it once, with a short call from Twilio, before you start dialing.",
    [
      { text: "Not now", style: "cancel" },
      { text: "Verify now", onPress: () => router.push("/caller-id") },
    ],
  );
}

/**
 * True when calling may go ahead; otherwise prompts and returns false. Only
 * in-app calls need it: the phone's own dialer shows the phone's own number.
 */
export function ensureCallerIdOrPrompt(): boolean {
  if (getCallProvider().name !== "twilio") return true;
  if (isCallerIdReady(getRegisteredPhone(), getCallerIdState())) return true;
  promptCallerIdVerification();
  return false;
}
