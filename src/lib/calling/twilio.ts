import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import { NativeModules, Platform } from "react-native";
import { getTwilioAccessToken, TwilioTokenError } from "@/services/twilio";
import { isSupabaseConfigured } from "@/lib/supabase";
import { getSettings } from "@/services/settings";
import { startTrace } from "@/lib/debug";
import { recordCallStep } from "./diagnostics";
import { classifyCallEnding } from "./endings";
import { claimCallAudio, startRingback, stopRingback } from "./ringtone";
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
 * How long to wait for `voice.connect()` itself to come back.
 *
 * On iOS the SDK does not connect directly: it asks CallKit to start the call
 * and only reaches Twilio from CallKit's callback. If CallKit refuses the
 * transaction the SDK logs it natively and returns nothing — the promise is
 * neither resolved nor rejected, so an await here hangs for the life of the
 * process while no call is ever created. This turns that silence into an error.
 */
const CONNECT_TIMEOUT_MS = 12_000;

/** Rejects if `work` has not settled in time, so a hung native call surfaces. */
async function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer!);
  }
}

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
 * Hangs the call up once it has rung for the user's chosen ring duration.
 *
 * The voice endpoint is told the same limit as its `<Dial timeout>`, but
 * Twilio will not go below 5s and counts from slightly before the far end
 * rings. This timer is what holds the call to the exact number chosen, and is
 * the only limit an endpoint that predates the setting will honour.
 */
let ringLimit: ReturnType<typeof setTimeout> | null = null;

function clearRingLimit(): void {
  if (ringLimit) clearTimeout(ringLimit);
  ringLimit = null;
}

/** Start the ring clock, once per call, from the moment it is ringing. */
function startRingLimit(
  call: TwilioCall,
  onStatus: StatusSink,
  trace: (step: string, detail?: Record<string, unknown>) => void,
  seconds: number,
): void {
  if (ringLimit) return;
  ringLimit = setTimeout(() => {
    ringLimit = null;
    const { Call } = loadSdk();
    const state = call.getState();
    if (state === Call.State.Connected || state === Call.State.Disconnected) return;

    trace("ring duration reached", { seconds });
    stopRingback();
    // Stamped before hanging up so the attempt reads as a plain no answer —
    // the same ending Twilio's own <Dial timeout> produces — and Fast mode
    // records it and moves on.
    onStatus({
      providerCallId: call.getSid(),
      endedAt: nowSeconds(),
      errorCode: NO_ANSWER_CODE,
      errorMessage: describeError(NO_ANSWER_CODE, `No answer after ${seconds}s`),
    });
    if (activeCall === call) activeCall = null;
    void call.disconnect().catch(() => undefined);
  }, seconds * 1000);
}

/** SIP 487: what a ring that runs out ends as. See endings.ts. */
const NO_ANSWER_CODE = "31487";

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
  /** Twilio's Call SID, which looks the call up in Twilio's own logs. */
  callSid?: string;
};

let lastFailure: TwilioFailure | null = null;

export function getLastTwilioFailure(): TwilioFailure | null {
  return lastFailure;
}

function recordFailure(
  stage: string,
  code: number | string | undefined,
  message: string,
  callSid?: string,
): void {
  lastFailure = { at: Date.now(), stage, code, message, callSid };
  recordCallStep("failure", { stage, code, message, callSid });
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

/**
 * Whether the user has put the current call on the loudspeaker.
 *
 * Kept here rather than only on screen because the call's own events re-route
 * the audio when it connects: without this, a speaker switched on while the
 * phone was still ringing would be put back on the earpiece the moment they
 * answered. Reset for every new call, to the user's default.
 */
let speakerOn = false;

/**
 * Ask Twilio's own device manager for the earpiece (or the loudspeaker, when
 * the user has switched to it), explicitly.
 *
 * The OS route selection that runs while the ringback shares the session does
 * not always leave the earpiece the winner, and `claimCallAudio` only asks the
 * OS session for the category a call needs — it names no physical output.
 * This names one: Twilio is the thing actually running the call's audio, and
 * asking it directly beats hoping the session change was enough.
 *
 * Best-effort and never awaited by its caller: a call still works over
 * whatever Twilio already picked if the device list is empty, has no
 * earpiece, or the native call rejects the request.
 */
async function routeCallAudio(): Promise<boolean> {
  try {
    const { AudioDevice } = loadSdk();
    const wanted = speakerOn ? AudioDevice.Type.Speaker : AudioDevice.Type.Earpiece;
    const { audioDevices } = await getVoice().getAudioDevices();
    const device = audioDevices.find((candidate) => candidate.type === wanted);
    if (!device) return false;
    await device.select();
    return true;
  } catch {
    // Twilio's own default route beats a thrown error over a live call.
    return false;
  }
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

/**
 * What Twilio's token errors actually mean for this app.
 *
 * These all surface as "Authentication failed", which points at the phone when
 * the problem is always the server: the credentials the token is signed with.
 * Naming the cause saves the next person the hunt this one took.
 */
const TOKEN_ERROR_HELP: Record<string, string> = {
  "20101": "The access token was rejected. Check TWILIO_API_KEY_SID and TWILIO_API_KEY_SECRET.",
  "20103": "The access token's issuer or account does not match the API key.",
  "20104": "The access token expired before the call started.",
  "20105": "The access token is not valid yet — the server's clock may be ahead.",
  "20106": "The access token's grants are wrong. Check TWILIO_TWIML_APP_SID.",
  "20107": "The access token's signature is wrong. TWILIO_API_KEY_SECRET does not match the key.",
  "20151":
    "Twilio rejected the access token. The API key is deleted, revoked, or belongs to a different account — create a new Standard API Key and update TWILIO_API_KEY_SID and TWILIO_API_KEY_SECRET.",
};

/**
 * A code and message in one line, for the attempt row and the UI.
 *
 * The code stays at the front so it can be classified again when read back,
 * but the words after it are the ones worth reading: most of these codes are
 * not faults, and Twilio's own phrasing ("Request Terminated") reads like a
 * breakage when it means nobody answered.
 */
function describeError(code: number | string | undefined, message: string): string {
  if (code === undefined) return message;

  const help = TOKEN_ERROR_HELP[String(code)];
  if (help) return `[${code}] ${message}

${help}`;

  const ending = classifyCallEnding(code);
  return ending.fault
    ? `[${code}] ${message}`
    : `[${code}] ${ending.label} — ${ending.detail}`;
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
  ringSeconds: number,
): void {
  const { Call } = loadSdk();

  const report = (providerStatus: string, extra: Record<string, unknown> = {}) => {
    onStatus({ providerStatus, providerCallId: call.getSid(), ...extra });
  };

  call.on(Call.Event.Ringing, () => {
    trace("Ringing", { sid: call.getSid() });
    report(Call.Event.Ringing);
    startRingLimit(call, onStatus, trace, ringSeconds);
    settle({ ok: true, providerCallId: call.getSid(), providerStatus: Call.Event.Ringing });
  });

  call.on(Call.Event.Connected, () => {
    clearRingLimit();
    claimCallAudio();
    void routeCallAudio();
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
    clearRingLimit();
    stopRingback();
    activeCall = null;
    const { code, message } = readError(error);
    trace("ConnectFailure", { code, message });
    recordFailure("connect_failure", code, message, call.getSid());

    report(Call.Event.ConnectFailure, {
      endedAt: nowSeconds(),
      errorCode: code,
      errorMessage: describeError(code, message),
    });
    settle({ ok: false, code: `twilio_${code ?? "connect_failure"}`, message: describeError(code, message) });
  });

  call.on(Call.Event.Disconnected, (error) => {
    clearRingLimit();
    stopRingback();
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
    if (detail) recordFailure("disconnected", detail.code, detail.message, call.getSid());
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

    /**
     * The call carries audio, so the microphone is not optional.
     *
     * iOS raises its own prompt when the audio session starts, which is after
     * the attempt has been counted and far too late to explain anything. Worse,
     * a single earlier "Don't Allow" makes every later call fail with no audio
     * and no message. Asking here means a refusal costs the lead nothing and
     * says what to do about it.
     */
    recordCallStep("microphone check started");
    const existing = await getRecordingPermissionsAsync().catch(() => null);
    let granted = existing?.granted ?? false;
    let prompted = false;

    // Only worth prompting when iOS will actually show one.
    if (!granted && existing?.canAskAgain !== false) {
      prompted = true;
      const asked = await requestRecordingPermissionsAsync().catch(() => null);
      granted = asked?.granted ?? false;
    }
    recordCallStep("microphone permission result", { granted, prompted });

    if (!granted) {
      recordFailure("microphone", "permission_denied", "Microphone permission was not granted");
      return {
        ok: false,
        code: "microphone_denied",
        message:
          "Calls need the microphone.\nTurn it on in Settings > Auto Dialer > Microphone, then try again.",
      };
    }

    return { ok: true };
  },

  async placeCall({ phone, onStatus }): Promise<PlacedCall> {
    const log = startTrace("twilio");

    // Everything the console trace records also goes to the on-device panel,
    // so a failure in a store build can be read without a laptop attached.
    const trace = (step: string, detail?: Record<string, unknown>) => {
      log(step, detail);
      recordCallStep(step, detail);
    };

    trace("native available", { available: isTwilioNativeAvailable() });

    clearRingLimit();
    const { ringDuration: ringSeconds, speakerByDefault } = getSettings();
    speakerOn = speakerByDefault;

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
      trace("exception caught", { where: "token", message });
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

      /**
       * The destination travels as `Destination`, not `To`.
       *
       * `To` is one of Twilio's own request parameters. A call from a client
       * into a TwiML App has no destination number of its own, so Twilio sends
       * an empty `To` and it overwrites a custom parameter of the same name —
       * the endpoint then sees `To=` and cannot build the <Dial>. `To` is still
       * sent for compatibility, but `Destination` is what is read.
       */
      trace("voice.connect starting", { paramKeys: "Destination,To,RingSeconds", ringSeconds });
      call = await withTimeout(
        instance.connect(token, {
          // `RingSeconds` becomes the endpoint's <Dial timeout>.
          params: { Destination: phone, To: phone, RingSeconds: String(ringSeconds) },
          contactHandle: phone,
        }),
        CONNECT_TIMEOUT_MS,
        // iOS reaches Twilio only through CallKit; if CallKit refuses to start
        // the call the SDK logs it and never settles this promise.
        "voice.connect never returned. On iOS this means CallKit refused to start the call — usually the microphone is blocked, another call is still registered with the system, or CallKit is unavailable on this device.",
      );
      trace("voice.connect returned");
      trace("returned call SID/state", { sid: call.getSid() ?? null, state: call.getState() ?? null });
    } catch (error) {
      const { code, message } = readError(error);
      recordFailure("connect", code, message);
      trace("exception caught", { where: "voice.connect", code, message });
      return { ok: false, code: "twilio_connect_failed", message: describeError(code, message) };
    }

    activeCall = call;

    // Waiting starts now, not when Twilio gets round to saying "ringing".
    void startRingback();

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
        clearInterval(poll);
        trace("settled", { ok: result.ok, code: result.ok ? undefined : result.code });
        resolve(result);
      };

      /**
       * Read the call's own state, rather than waiting to be told.
       *
       * Listeners are attached after `connect()` resolves, so an event raised
       * in between is emitted to nobody and never arrives — the call rings in
       * the earpiece while the screen still says it is starting. The state is
       * authoritative and survives a missed event, so it is checked
       * immediately and then polled until something is definite.
       */
      const checkState = () => {
        if (settled) return;
        const { Call } = loadSdk();
        const state = call.getState();

        if (state === Call.State.Ringing) {
          trace("state is ringing", { sid: call.getSid() });
          onStatus({ providerStatus: Call.Event.Ringing, providerCallId: call.getSid() });
          startRingLimit(call, onStatus, trace, ringSeconds);
          settle({ ok: true, providerCallId: call.getSid(), providerStatus: Call.Event.Ringing });
          return;
        }

        if (state === Call.State.Connected) {
          claimCallAudio();
          void routeCallAudio();
          trace("state is connected", { sid: call.getSid() });
          onStatus({
            providerStatus: Call.Event.Connected,
            providerCallId: call.getSid(),
            answeredAt: nowSeconds(),
          });
          settle({ ok: true, providerCallId: call.getSid(), providerStatus: Call.Event.Connected });
          return;
        }

        if (state === Call.State.Disconnected) {
          stopRingback();
          trace("state is disconnected before ringing");
          settle({
            ok: false,
            code: "twilio_disconnected",
            message: "The call ended before it connected.",
          });
        }
      };

      const poll = setInterval(checkState, 400);

      const timer = setTimeout(() => {
        clearInterval(poll);
        stopRingback();
        recordFailure(
          "timeout",
          undefined,
          `No ringing within ${RINGING_TIMEOUT_MS / 1000}s`,
          call.getSid(),
        );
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

      wireEvents(call, onStatus, settle, trace, ringSeconds);
      checkState();
    });
  },

  async endCall(): Promise<void> {
    clearRingLimit();
    stopRingback();
    const call = activeCall;
    activeCall = null;
    if (!call) return;
    await call.disconnect().catch(() => undefined);
  },

  async setSpeaker(on: boolean): Promise<boolean> {
    speakerOn = on;
    recordCallStep(on ? "speaker on" : "speaker off");
    return routeCallAudio();
  },
};
