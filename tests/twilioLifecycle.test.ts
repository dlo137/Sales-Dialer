import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeModules } from "react-native";
import type { CallStatusUpdate } from "@/lib/calling/types";

/**
 * The Twilio call lifecycle.
 *
 * `voice.connect()` resolving only means a Call object exists — it says
 * nothing about the far end. These tests drive the SDK's own events to prove
 * the provider waits for a real one before reporting success, and that a
 * failure carries Twilio's actual code and message rather than a blank.
 */

const EVENTS = {
  Ringing: "ringing",
  Connected: "connected",
  Reconnecting: "reconnecting",
  Reconnected: "reconnected",
  ConnectFailure: "connectFailure",
  Disconnected: "disconnected",
} as const;

/** Distinct values; only identity matters to the provider. */
const STATES = {
  Connected: "state:connected",
  Connecting: "state:connecting",
  Disconnected: "state:disconnected",
  Reconnecting: "state:reconnecting",
  Ringing: "state:ringing",
} as const;

/** A stand-in Call whose events the test fires by hand. */
class FakeCall {
  private handlers = new Map<string, (arg?: unknown) => void>();
  disconnect = vi.fn(async () => undefined);
  constructor(
    private sid: string | undefined = "CA123",
    private state: string = STATES.Connecting,
  ) {}
  setState(state: string) {
    this.state = state;
  }
  on(event: string, handler: (arg?: unknown) => void) {
    this.handlers.set(event, handler);
  }
  emit(event: string, arg?: unknown) {
    this.handlers.get(event)?.(arg);
  }
  getSid() {
    return this.sid;
  }
  getState() {
    return this.state;
  }
}

let currentCall: FakeCall;

vi.mock("@/services/twilio", () => ({
  getTwilioAccessToken: vi.fn(async () => "header.payload.signature"),
  TwilioTokenError: class extends Error {
    code = "token_failed";
  },
}));

vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  getSupabase: () => ({}),
  SupabaseNotConfiguredError: class extends Error {},
}));

async function loadProvider() {
  const mod = await import("@/lib/calling/twilio");
  mod.__setTwilioSdkForTests({
    Voice: class {
      async connect() {
        return currentCall;
      }
    },
    Call: { Event: EVENTS, State: STATES },
  } as never);
  return mod;
}

beforeEach(() => {
  vi.resetModules();
  currentCall = new FakeCall();
  NativeModules.TwilioVoiceReactNative = { connect: () => undefined };
});

afterEach(async () => {
  const mod = await import("@/lib/calling/twilio");
  mod.__setTwilioSdkForTests(null);
  delete NativeModules.TwilioVoiceReactNative;
  vi.useRealTimers();
});

/** Place a call and fire `event` once the provider has wired its handlers. */
async function placeAndEmit(event: string, arg?: unknown) {
  const { twilioProvider } = await loadProvider();
  const updates: CallStatusUpdate[] = [];

  const pending = twilioProvider.placeCall({
    phone: "+14075550142",
    onStatus: (u) => updates.push(u),
  });

  // Let placeCall get as far as attaching its listeners.
  await new Promise((resolve) => setImmediate(resolve));
  currentCall.emit(event, arg);

  return { result: await pending, updates };
}

describe("a call that reaches the far end", () => {
  it("reports success once Twilio says it is ringing", async () => {
    const { result, updates } = await placeAndEmit(EVENTS.Ringing);

    expect(result.ok).toBe(true);
    expect(updates.some((u) => u.providerStatus === EVENTS.Ringing)).toBe(true);
  });

  it("records answeredAt when the call connects", async () => {
    const { result, updates } = await placeAndEmit(EVENTS.Connected);

    expect(result.ok).toBe(true);
    const connected = updates.find((u) => u.providerStatus === EVENTS.Connected);
    expect(connected?.answeredAt).toBeTypeOf("number");
  });
});

describe("a call that never reaches the far end", () => {
  it("fails with Twilio's own code and message on ConnectFailure", async () => {
    const { result, updates } = await placeAndEmit(EVENTS.ConnectFailure, {
      code: 31005,
      message: "Connection declined",
    });

    // The critical assertion: connect() resolved, but this is NOT a success.
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toContain("31005");
      expect(result.message).toContain("31005");
      expect(result.message).toContain("Connection declined");
    }

    const failure = updates.find((u) => u.providerStatus === EVENTS.ConnectFailure);
    expect(failure?.errorCode).toBe(31005);
    expect(failure?.errorMessage).toContain("Connection declined");
    expect(failure?.endedAt).toBeTypeOf("number");
  });

  it("exposes the failure for the diagnostics panel", async () => {
    await placeAndEmit(EVENTS.ConnectFailure, { code: 31005, message: "Connection declined" });
    // Imported directly: loadProvider() reinstalls the fake SDK, which resets
    // the recorded failure this test is about.
    const { getLastTwilioFailure } = await import("@/lib/calling/twilio");

    const failure = getLastTwilioFailure();
    expect(failure?.code).toBe(31005);
    expect(failure?.message).toBe("Connection declined");
    // Never a credential.
    expect(JSON.stringify(failure)).not.toContain("header.payload.signature");
  });

  it("treats a disconnect before ringing as a failure, not a call", async () => {
    const { result, updates } = await placeAndEmit(EVENTS.Disconnected);

    expect(result.ok).toBe(false);
    const ended = updates.find((u) => u.providerStatus === EVENTS.Disconnected);
    expect(ended?.endedAt).toBeTypeOf("number");
  });

  it("hangs up and fails when Twilio never reports anything", async () => {
    vi.useFakeTimers();
    const { twilioProvider } = await loadProvider();

    const pending = twilioProvider.placeCall({ phone: "+14075550142", onStatus: () => {} });
    await vi.advanceTimersByTimeAsync(25_000);

    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("twilio_no_ringing");
    expect(currentCall.disconnect).toHaveBeenCalled();
  });
});

describe("a call that connects and then drops", () => {
  it("keeps reporting after success, so the ending is still recorded", async () => {
    const { twilioProvider } = await loadProvider();
    const updates: CallStatusUpdate[] = [];

    const pending = twilioProvider.placeCall({
      phone: "+14075550142",
      onStatus: (u) => updates.push(u),
    });
    await new Promise((resolve) => setImmediate(resolve));

    currentCall.emit(EVENTS.Ringing);
    const result = await pending;
    expect(result.ok).toBe(true);

    currentCall.emit(EVENTS.Connected);
    currentCall.emit(EVENTS.Disconnected);

    expect(updates.map((u) => u.providerStatus)).toEqual([
      EVENTS.Ringing,
      EVENTS.Connected,
      EVENTS.Disconnected,
    ]);
    expect(updates.at(-1)?.endedAt).toBeTypeOf("number");
  });
});

describe("the ringback over a live call", () => {
  /**
   * Read through the specifier, not the stub's path: `loadProvider` resets the
   * module registry, so the instance the provider is playing through is only
   * reachable by importing it the same way it did.
   */
  type AudioSpies = {
    audioPlayers: { options?: { keepAudioSessionActive?: boolean }; events: string[] }[];
  };

  const spies = async () => ((await import("expo-audio")) as unknown as AudioSpies);

  it("plays while the far end rings", async () => {
    await placeAndEmit(EVENTS.Ringing);

    const { audioPlayers } = await spies();
    expect(audioPlayers[0]?.events).toContain("play");
  });

  it("stops the moment the far end picks up, without taking the call's audio", async () => {
    const { twilioProvider } = await loadProvider();
    const pending = twilioProvider.placeCall({ phone: "+14075550142", onStatus: () => {} });
    await new Promise((resolve) => setImmediate(resolve));

    currentCall.emit(EVENTS.Ringing);
    await pending;
    currentCall.emit(EVENTS.Connected);

    const { audioPlayers } = await spies();
    // Pickup is where this used to go wrong: the pause landed on a session the
    // call was still using, so the greeting cut out a second or two in.
    expect(audioPlayers[0]?.events).toEqual(["seekTo", "play", "pause"]);
    expect(audioPlayers[0]?.options?.keepAudioSessionActive).toBe(true);
  });
});

describe("an event raised before the listeners existed", () => {
  it("is recovered from the call's own state", async () => {
    // The real failure this covers: connect() resolves, Twilio raises Ringing
    // immediately, and the listeners attach a tick too late. The event is gone
    // — the state is not. Ringback in the earpiece, "Starting call…" on screen.
    currentCall = new FakeCall("CA999", STATES.Ringing);
    const { twilioProvider } = await loadProvider();

    const updates: CallStatusUpdate[] = [];
    const result = await twilioProvider.placeCall({
      phone: "+14075550142",
      onStatus: (u) => updates.push(u),
    });

    expect(result.ok).toBe(true);
    expect(updates.some((u) => u.providerStatus === EVENTS.Ringing)).toBe(true);
  });

  it("is recovered when the call is already connected", async () => {
    currentCall = new FakeCall("CA999", STATES.Connected);
    const { twilioProvider } = await loadProvider();

    const updates: CallStatusUpdate[] = [];
    const result = await twilioProvider.placeCall({
      phone: "+14075550142",
      onStatus: (u) => updates.push(u),
    });

    expect(result.ok).toBe(true);
    expect(updates.find((u) => u.providerStatus === EVENTS.Connected)?.answeredAt).toBeTypeOf(
      "number",
    );
  });

  it("is picked up by the poll when the state changes late", async () => {
    vi.useFakeTimers();
    currentCall = new FakeCall("CA999", STATES.Connecting);
    const { twilioProvider } = await loadProvider();

    const pending = twilioProvider.placeCall({ phone: "+14075550142", onStatus: () => {} });
    await vi.advanceTimersByTimeAsync(100);

    // No event, just the state moving on, as happens when the emit is missed.
    currentCall.setState(STATES.Ringing);
    await vi.advanceTimersByTimeAsync(600);

    await expect(pending).resolves.toMatchObject({ ok: true });
  });
});

describe("the destination parameter", () => {
  it("is sent under a name Twilio does not reserve", async () => {
    // `To` is Twilio's own parameter. For a client-originated call it arrives
    // empty and overwrites a custom parameter of the same name, which is what
    // left the TwiML endpoint with "To=" and no number to dial.
    let sent: Record<string, string> | undefined;
    currentCall = new FakeCall("CA123", STATES.Ringing);

    const { twilioProvider, __setTwilioSdkForTests } = await import("@/lib/calling/twilio");
    __setTwilioSdkForTests({
      Voice: class {
        async connect(_token: string, options: { params?: Record<string, string> }) {
          sent = options?.params;
          return currentCall;
        }
      },
      Call: { Event: EVENTS, State: STATES },
    } as never);

    await twilioProvider.placeCall({ phone: "+14075550142", onStatus: () => {} });

    expect(sent?.Destination).toBe("+14075550142");
    // Still sent, so a deployed endpoint reading only `To` keeps working.
    expect(sent?.To).toBe("+14075550142");
  });
});

describe("a connect that never comes back", () => {
  it("fails instead of hanging forever", async () => {
    // The iOS reality this guards: CallKit refuses the transaction, the SDK
    // logs it natively, and the promise is neither resolved nor rejected. The
    // call never reaches Twilio and the screen waits for a call that will
    // never exist.
    vi.useFakeTimers();
    const { twilioProvider, __setTwilioSdkForTests } = await import("@/lib/calling/twilio");
    __setTwilioSdkForTests({
      Voice: class {
        connect() {
          return new Promise(() => {});
        }
      },
      Call: { Event: EVENTS, State: STATES },
    } as never);

    const pending = twilioProvider.placeCall({ phone: "+14075550142", onStatus: () => {} });
    await vi.advanceTimersByTimeAsync(15_000);

    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/CallKit/i);
  }, 30000);

  it("records the stall in diagnostics", async () => {
    vi.useFakeTimers();
    const { twilioProvider, __setTwilioSdkForTests } = await import("@/lib/calling/twilio");
    const { beginCallDiagnostics, getCallDiagnostics } = await import("@/lib/calling/diagnostics");
    __setTwilioSdkForTests({
      Voice: class {
        connect() {
          return new Promise(() => {});
        }
      },
      Call: { Event: EVENTS, State: STATES },
    } as never);

    beginCallDiagnostics("+14075550142");
    const pending = twilioProvider.placeCall({ phone: "+14075550142", onStatus: () => {} });
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;

    const steps = getCallDiagnostics().map((s) => s.step);
    // Entered but never returned: the last connect line is "starting".
    expect(steps).toContain("voice.connect starting");
    expect(steps).not.toContain("voice.connect returned");
    expect(steps).toContain("exception caught");
  }, 30000);
});

describe("explaining Twilio's token errors", () => {
  it("says what 20151 actually means", async () => {
    const { result } = await placeAndEmit(EVENTS.ConnectFailure, {
      code: 20151,
      message: "Authentication Failed",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("20151");
      // The bare code points at the phone; the cause is always the credentials.
      expect(result.message).toMatch(/API key/i);
      expect(result.message).toMatch(/TWILIO_API_KEY_SECRET/);
    }
  });

  it("leaves an unrecognised code as reported", async () => {
    const { result } = await placeAndEmit(EVENTS.ConnectFailure, {
      code: 31005,
      message: "Connection declined",
    });

    if (!result.ok) expect(result.message).toBe("[31005] Connection declined");
  });
});
