import Constants, { ExecutionEnvironment } from "expo-constants";
import { NativeModules, Platform } from "react-native";
import { deviceProvider } from "./device";
import { unavailableProvider } from "./unavailable";
import { isTwilioNativeAvailable, twilioProvider } from "./twilio";
import type { CallProvider } from "./types";

export type {
  CallProvider,
  CallStatusUpdate,
  PlacedCall,
  PreflightResult,
  StatusSink,
} from "./types";
export { isTwilioNativeAvailable, getLastTwilioFailure, type TwilioFailure } from "./twilio";

/**
 * Expo Go, where the Twilio native module cannot exist at all.
 *
 * `executionEnvironment` is the supported way to tell the three cases apart:
 * StoreClient is Expo Go, Standalone is a store/TestFlight build, Bare is a
 * development build.
 */
export function isExpoGo(): boolean {
  return Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
}

/**
 * Which provider carries the call.
 *
 * Twilio whenever the native module is there. Expo Go, which can never load
 * it, keeps the `tel:` hand-off so the app stays usable while developing.
 *
 * A native build gets neither: if Twilio is missing from a binary that should
 * have it, the call is refused rather than quietly handed to the phone app.
 * Falling back there produced calls that looked placed, counted no attempt,
 * and left "No result recorded" behind — the failure has to be visible.
 */
export function getCallProvider(): CallProvider {
  if (isTwilioNativeAvailable()) return twilioProvider;
  if (isExpoGo()) return deviceProvider;

  return unavailableProvider(
    "In-app calling is unavailable in this build. The Twilio native module did not load, so the call was not placed.",
  );
}

export type CallProviderInfo = {
  /** Provider that will carry the next call. */
  name: string;
  /** True when audio stays inside the app. */
  inApp: boolean;
  /** Why, in a sentence the user can act on. */
  reason: string;
  /** Native module names the runtime exposes that mention Twilio. */
  twilioModules: string[];
  /** How many native modules are registered at all — 0 means none resolved. */
  nativeModuleCount: number;
};

/**
 * Why the call is going where it is going.
 *
 * The fallback to the OS dialer is deliberate but it used to be silent, which
 * is indistinguishable from a broken build: the call simply left the app. This
 * reports the decision so the dialer can say so, and lists any Twilio-shaped
 * native module names so a module registered under an unexpected name can be
 * told apart from one that never linked.
 */
export function describeCallProvider(): CallProviderInfo {
  let names: string[] = [];
  try {
    names = Object.keys(NativeModules ?? {});
  } catch {
    names = [];
  }

  const twilioModules = names.filter((name) => /twilio/i.test(name));
  const inApp = isTwilioNativeAvailable();

  if (inApp) {
    return {
      name: "twilio",
      inApp: true,
      reason: "Calls run inside the app over Twilio Voice.",
      twilioModules,
      nativeModuleCount: names.length,
    };
  }

  if (Platform.OS !== "ios" && Platform.OS !== "android") {
    return {
      name: "device",
      inApp: false,
      reason: "In-app calling is not available on this platform.",
      twilioModules,
      nativeModuleCount: names.length,
    };
  }

  return {
    name: isExpoGo() ? "device" : "unavailable",
    inApp: false,
    reason:
      twilioModules.length > 0
        ? `The Twilio module is present as ${twilioModules.join(", ")} but not under the expected name.`
        : isExpoGo()
          ? "Expo Go cannot load the Twilio module, so calls hand off to the phone app. A native build uses Twilio."
          : "The Twilio native module did not load. Calls are refused rather than handed to the phone app, so nothing goes untracked.",
    twilioModules,
    nativeModuleCount: names.length,
  };
}
