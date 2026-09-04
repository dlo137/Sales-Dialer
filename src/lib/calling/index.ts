import { NativeModules, Platform } from "react-native";
import { deviceProvider } from "./device";
import { isTwilioNativeAvailable, twilioProvider } from "./twilio";
import type { CallProvider } from "./types";

export type {
  CallProvider,
  CallStatusUpdate,
  PlacedCall,
  PreflightResult,
  StatusSink,
} from "./types";
export { isTwilioNativeAvailable } from "./twilio";

/**
 * Which provider carries the call.
 *
 * Chosen by what the binary can actually do, not by configuration: a build
 * with the Twilio native module calls through Twilio, and everything else —
 * Expo Go, the simulator, web — keeps the `tel:` hand-off it has always had.
 * That is what lets one codebase run in both places without a flag to forget
 * to set.
 *
 * Not cached: it is two cheap property reads, and re-checking each time means
 * a reload in Expo Go cannot leave a stale Twilio provider behind.
 */
export function getCallProvider(): CallProvider {
  return isTwilioNativeAvailable() ? twilioProvider : deviceProvider;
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
    name: "device",
    inApp: false,
    reason:
      twilioModules.length > 0
        ? `The Twilio module is present as ${twilioModules.join(", ")} but not under the expected name, so calls fall back to the phone app.`
        : "The Twilio native module did not load, so calls hand off to the phone app. In Expo Go this is expected; in a store build it means the module is in the binary but did not register.",
    twilioModules,
    nativeModuleCount: names.length,
  };
}
