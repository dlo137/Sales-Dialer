import { NativeModules, Platform } from "react-native";
import { getTwilioAccessToken, TwilioTokenError } from "@/services/twilio";
import { isSupabaseConfigured } from "@/lib/supabase";
import type { CallProvider, PlacedCall, PreflightResult, StatusSink } from "./types";

/**
 * Twilio Voice: the call happens inside the app.
 *
 * Everything here is loaded lazily and on purpose. `@twilio/voice-react-native-sdk`
 * builds a `NativeEventEmitter` over its native module the moment it is
 * imported, and in Expo Go that module does not exist — a plain top-level
 * import would crash the app on launch, on every screen, not just the dialer.
 * So the SDK is `require`d only after the native module has been confirmed
 * present, and `isTwilioNativeAvailable()` answers that question without
 * touching the SDK at all.
 */

/** Type-only: erased at compile time, so it never triggers a runtime load. */
type TwilioSdk = typeof import("@twilio/voice-react-native-sdk");
type TwilioCall = InstanceType<TwilioSdk["Call"]>;
type TwilioVoice = InstanceType<TwilioSdk["Voice"]>;

/**
 * Is the Twilio native module linked into this binary?
 *
 * True in a development build or TestFlight build, false in Expo Go and false
 * on web. Reads the native module registry directly — importing the SDK to ask
 * is exactly the crash this is here to prevent.
 */
export function isTwilioNativeAvailable(): boolean {
  try {
    if (Platform.OS !== "ios" && Platform.OS !== "android") return false;
    return NativeModules?.TwilioVoiceReactNative != null;
  } catch {
    return false;
  }
}

let sdk: TwilioSdk | null = null;
let voice: TwilioVoice | null = null;
let activeCall: TwilioCall | null = null;

function loadSdk(): TwilioSdk {
  if (!sdk) sdk = require("@twilio/voice-react-native-sdk") as TwilioSdk;
  return sdk;
}

function getVoice(): TwilioVoice {
  if (!voice) voice = new (loadSdk().Voice)();
  return voice;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * Forward the SDK's call lifecycle into the attempt row.
 *
 * The status strings written are the SDK's own event names, not invented ones.
 * The Call SID is re-read on every event because `getSid()` returns undefined
 * until Twilio has actually created the call — usually by `Ringing`.
 */
function wireEvents(call: TwilioCall, onStatus: StatusSink): void {
  const { Call } = loadSdk();

  const report = (providerStatus: string, extra: Record<string, unknown> = {}) => {
    onStatus({ providerStatus, providerCallId: call.getSid(), ...extra });
  };

  call.on(Call.Event.Ringing, () => report(Call.Event.Ringing));
  call.on(Call.Event.Connected, () => report(Call.Event.Connected, { answeredAt: nowSeconds() }));
  call.on(Call.Event.Reconnecting, () => report(Call.Event.Reconnecting));
  call.on(Call.Event.Reconnected, () => report(Call.Event.Reconnected));

  call.on(Call.Event.ConnectFailure, (error) => {
    activeCall = null;
    report(Call.Event.ConnectFailure, {
      endedAt: nowSeconds(),
      errorMessage: error?.message ?? "The call could not be connected",
    });
  });

  call.on(Call.Event.Disconnected, (error) => {
    activeCall = null;
    report(Call.Event.Disconnected, {
      endedAt: nowSeconds(),
      // A normal hang-up reports no error; only a failure carries one.
      ...(error ? { errorMessage: error.message } : {}),
    });
  });
}

export const twilioProvider: CallProvider = {
  name: "twilio",

  async preflight(): Promise<PreflightResult> {
    if (!isTwilioNativeAvailable()) {
      return {
        ok: false,
        code: "twilio_unavailable",
        message: "In-app calling needs a development build. Expo Go cannot load the Twilio module.",
      };
    }

    if (!isSupabaseConfigured()) {
      return {
        ok: false,
        code: "not_configured",
        message:
          "In-app calling is not configured.\nSet EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY.",
      };
    }

    return { ok: true };
  },

  async placeCall({ phone, onStatus }): Promise<PlacedCall> {
    // Fetched before the attempt is dialed, so a token failure is reported
    // cleanly rather than half-way into a call.
    let token: string;
    try {
      token = await getTwilioAccessToken();
    } catch (error) {
      return {
        ok: false,
        code: error instanceof TwilioTokenError ? error.code : "token_failed",
        message:
          error instanceof Error ? error.message : "Could not get permission to place the call",
      };
    }

    try {
      // `To` is read back by the twilio-voice Edge Function to build the
      // <Dial>. The name has to match what that function looks for.
      const call = await getVoice().connect(token, {
        params: { To: phone },
        contactHandle: phone,
      });

      activeCall = call;
      wireEvents(call, onStatus);

      return {
        ok: true,
        providerCallId: call.getSid(),
        providerStatus: call.getState(),
      };
    } catch (error) {
      return {
        ok: false,
        code: "twilio_connect_failed",
        message: error instanceof Error ? error.message : "Twilio could not start the call",
      };
    }
  },

  async endCall(): Promise<void> {
    const call = activeCall;
    activeCall = null;
    if (!call) return;
    await call.disconnect().catch(() => undefined);
  },
};
