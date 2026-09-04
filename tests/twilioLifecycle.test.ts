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

/** A stand-in Call whose events the test fires by hand. */
class FakeCall {
  private handlers = new Map<string, (arg?: unknown) => void>();
  disconnect = vi.fn(async () => undefined);
  constructor(
    private sid: string | undefined = "CA123",
    private state = "connecting",
  ) {}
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
    Call: { Event: EVENTS },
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
