import { NativeModules, Platform } from "react-native";
import { getTwilioAccessToken, TwilioTokenError } from "@/services/twilio";
import { isSupabaseConfigured } from "@/lib/supabase";
import { startTrace } from "@/lib/debug";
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
 * How long to wait for Twilio to say the call is ringing.
 *
 * `voice.connect()` resolves as soon as a Call object exists, which is long
 * before — and independent of — the far end ringing. Without a deadline a call
 * that never reaches the carrier would sit on screen looking live forever.
 */
const RINGING_TIMEOUT_MS = 20_000;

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

/**
 * The last thing Twilio refused to do, kept for the diagnostics panel.
 *
 * Carries no token and no credential — only Twilio's own error code and
 * message, which is exactly what is needed to tell a bad TwiML app from a
 * bad caller ID from an unreachable number.
 */
export type TwilioFailure = {
  at: number;
  stage: string;
  code?: number | string;
  message: string;
};

let lastFailure: TwilioFailure | null = null;

export function getLastTwilioFailure(): TwilioFailure | null {
  return lastFailure;
}

function recordFailure(stage: string, code: number | string | undefined, message: string): void {
  lastFailure = { at: Date.now(), stage, code, message };
}

/**
 * Test seam.
 *
 * The SDK is reached through `require` so it loads only after the native
 * module is confirmed present, and a `require` cannot be intercepted by the
 * test runner the way an import can. This lets the lifecycle be driven
 * off-device without changing how the app loads the SDK: nothing in the app
 * ever calls it, and with no override the `require` below is what runs.
 */
let sdkOverride: TwilioSdk | null = null;

export function __setTwilioSdkForTests(fake: TwilioSdk | null): void {
  sdkOverride = fake;
  sdk = null;
  voice = null;
  activeCall = null;
  lastFailure = null;
}

function loadSdk(): TwilioSdk {
  if (sdkOverride) return sdkOverride;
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

/** Twilio errors carry a numeric `code` alongside the message; keep both. */
function readError(error: unknown): { code?: number | string; message: string } {
  if (error && typeof error === "object") {
    const e = error as { code?: number | string; message?: string };
    return { code: e.code, message: e.message ?? "Twilio reported an error with no message" };
  }
  return { message: typeof error === "string" ? error : "Twilio reported an unknown error" };
}

/** A code and message in one line, for the attempt row and the UI. */
function describeError(code: number | string | undefined, message: string): string {
  return code === undefined ? message : `[${code}] ${message}`;
}

/**
 * Forward the SDK's call lifecycle into the attempt row, and decide whether
 * the call ever actually started.
 *
 * `settle` is called once, with the first outcome that is real: ringing or
 * connected means the call is genuinely under way, and a failure before either
 * means it never was. Later events keep reporting after settling, so a call
 * that connects and then drops still records its ending.
 *
 * The status strings written are the SDK's own event names, not invented ones.
 * The Call SID is re-read on every event because `getSid()` returns undefined
 * until Twilio has actually created the call — usually by `Ringing`.
 */
function wireEvents(
  call: TwilioCall,
  onStatus: StatusSink,
  settle: (result: PlacedCall) => void,
  trace: (step: string, detail?: Record<string, unknown>) => void,
): void {
  const { Call } = loadSdk();

  const report = (providerStatus: string, extra: Record<string, unknown> = {}) => {
    onStatus({ providerStatus, providerCallId: call.getSid(), ...extra });
  };

  call.on(Call.Event.Ringing, () => {
    trace("Ringing", { sid: call.getSid() });
    report(Call.Event.Ringing);
    settle({ ok: true, providerCallId: call.getSid(), providerStatus: Call.Event.Ringing });
  });

  call.on(Call.Event.Connected, () => {
    trace("Connected", { sid: call.getSid() });
    report(Call.Event.Connected, { answeredAt: nowSeconds() });
    settle({ ok: true, providerCallId: call.getSid(), providerStatus: Call.Event.Connected });
  });

  call.on(Call.Event.Reconnecting, () => {
    trace("Reconnecting");
    report(Call.Event.Reconnecting);
  });

  call.on(Call.Event.Reconnected, () => {
    trace("Reconnected");
    report(Call.Event.Reconnected);
  });

  call.on(Call.Event.ConnectFailure, (error) => {
    activeCall = null;
    const { code, message } = readError(error);
    trace("ConnectFailure", { code, message });
    recordFailure("connect_failure", code, message);

    report(Call.Event.ConnectFailure, {
      endedAt: nowSeconds(),
      errorCode: code,
      errorMessage: describeError(code, message),
    });
    settle({ ok: false, code: `twilio_${code ?? "connect_failure"}`, message: describeError(code, message) });
  });

  call.on(Call.Event.Disconnected, (error) => {
    activeCall = null;
    const detail = error ? readError(error) : null;
    trace("Disconnected", { code: detail?.code, message: detail?.message });

    report(Call.Event.Disconnected, {
      endedAt: nowSeconds(),
      // A normal hang-up reports no error; only a failure carries one.
      ...(detail
        ? { errorCode: detail.code, errorMessage: describeError(detail.code, detail.message) }
        : {}),
    });

    // Disconnecting before anything rang means the call never happened.
    if (detail) recordFailure("disconnected", detail.code, detail.message);
    settle({
      ok: false,
      code: `twilio_${detail?.code ?? "disconnected"}`,
      message: detail
        ? describeError(detail.code, detail.message)
        : "The call ended before it connected.",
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
    const trace = startTrace("twilio");
    trace("native available", { available: isTwilioNativeAvailable() });

    // Fetched before the attempt is dialed, so a token failure is reported
    // cleanly rather than half-way into a call.
    let token: string;
    try {
      trace("token request started");
      token = await getTwilioAccessToken();
      trace("token request succeeded", { length: token.length });
    } catch (error) {
      const { code, message } = readError(error);
      recordFailure("token", error instanceof TwilioTokenError ? error.code : code, message);
      trace("token request failed", { message });
      return {
        ok: false,
        code: error instanceof TwilioTokenError ? error.code : "token_failed",
        message: message || "Could not get permission to place the call",
      };
    }

    let call: TwilioCall;
    try {
      const instance = getVoice();
      trace("voice instance created");

      // `To` is read back by the twilio-voice Edge Function to build the
      // <Dial>. The name has to match what that function looks for.
      call = await instance.connect(token, { params: { To: phone }, contactHandle: phone });
      trace("voice.connect returned", { state: call.getState(), sid: call.getSid() });
    } catch (error) {
      const { code, message } = readError(error);
      recordFailure("connect", code, message);
      trace("voice.connect threw", { code, message });
      return { ok: false, code: "twilio_connect_failed", message: describeError(code, message) };
    }

    activeCall = call;

    /**
     * A resolved `connect()` only means a Call object exists — not that the
     * far end is ringing. Wait for Twilio to say which it is, so a call that
     * never leaves the SDK is reported as the failure it is instead of being
     * counted as an attempt and shown as live.
     */
    return await new Promise<PlacedCall>((resolve) => {
      let settled = false;

      const settle = (result: PlacedCall) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        trace("settled", { ok: result.ok, code: result.ok ? undefined : result.code });
        resolve(result);
      };

      const timer = setTimeout(() => {
        recordFailure("timeout", undefined, `No ringing within ${RINGING_TIMEOUT_MS / 1000}s`);
        trace("timed out waiting for ringing");
        void call.disconnect().catch(() => undefined);
        activeCall = null;
        settle({
          ok: false,
          code: "twilio_no_ringing",
          message:
            "Twilio accepted the call but never reported it ringing. Check the TwiML App's Voice URL and the caller ID.",
        });
      }, RINGING_TIMEOUT_MS);

      wireEvents(call, onStatus, settle, trace);
    });
  },

  async endCall(): Promise<void> {
    const call = activeCall;
    activeCall = null;
    if (!call) return;
    await call.disconnect().catch(() => undefined);
  },
};
