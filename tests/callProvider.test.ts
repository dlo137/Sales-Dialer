import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Linking, NativeModules } from "react-native";
import { getCallProvider, isExpoGo, isTwilioNativeAvailable } from "@/lib/calling";
import { pretendExpoGo, pretendNativeBuild } from "./helpers/expoConstantsStub";

/**
 * Provider selection, against the real selector.
 *
 * Two things decide it: whether the Twilio native module is linked in, and
 * whether this is Expo Go. The stubs for `react-native` and `expo-constants`
 * let both be set, so every combination of the two real builds is covered
 * without any native code.
 *
 * The rule under test is that a native build never reaches `tel:`. Falling
 * back there produced calls that looked placed, counted no attempt, and left
 * nothing in the history.
 */

const MODULE_KEY = "TwilioVoiceReactNative";

function linkTwilioModule() {
  NativeModules[MODULE_KEY] = { connect: () => undefined };
}

beforeEach(() => {
  pretendNativeBuild();
});

afterEach(() => {
  delete NativeModules[MODULE_KEY];
  // Back to the suite-wide default so other files see Expo Go.
  pretendExpoGo();
  vi.restoreAllMocks();
});

describe("choosing how a call is carried", () => {
  it("uses Twilio once the native module is linked in", () => {
    linkTwilioModule();

    expect(isTwilioNativeAvailable()).toBe(true);
    expect(getCallProvider().name).toBe("twilio");
  });

  it("uses Twilio in Expo Go too, if the module is somehow there", () => {
    pretendExpoGo();
    linkTwilioModule();

    expect(getCallProvider().name).toBe("twilio");
  });

  it("allows the device dialer in Expo Go, which can never load Twilio", () => {
    pretendExpoGo();

    expect(isExpoGo()).toBe(true);
    expect(isTwilioNativeAvailable()).toBe(false);
    expect(getCallProvider().name).toBe("device");
  });

  it("refuses in a native build with no Twilio, rather than falling back", () => {
    // The regression this exists for: a store build silently handing the call
    // to the phone app.
    expect(isExpoGo()).toBe(false);
    expect(isTwilioNativeAvailable()).toBe(false);
    expect(getCallProvider().name).toBe("unavailable");
  });

  it("re-checks each time, so a reload cannot strand a stale provider", () => {
    expect(getCallProvider().name).toBe("unavailable");
    linkTwilioModule();
    expect(getCallProvider().name).toBe("twilio");
    delete NativeModules[MODULE_KEY];
    expect(getCallProvider().name).toBe("unavailable");
  });
});

describe("a native build without Twilio", () => {
  it("never opens the system dialer", async () => {
    const openURL = vi.spyOn(Linking, "openURL");
    const provider = getCallProvider();

    await expect(provider.preflight("+14075550142")).resolves.toMatchObject({
      ok: false,
      code: "twilio_unavailable",
    });
    await expect(
      provider.placeCall({ phone: "+14075550142", onStatus: () => {} }),
    ).resolves.toMatchObject({ ok: false, code: "twilio_unavailable" });

    expect(openURL).not.toHaveBeenCalled();
  });

  it("says why, rather than failing blankly", async () => {
    const result = await getCallProvider().preflight("+14075550142");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/not placed|did not load/i);
  });
});

describe("the device provider, in Expo Go only", () => {
  beforeEach(() => pretendExpoGo());

  it("reports itself as the fallback and never claims a call id", async () => {
    const provider = getCallProvider();

    expect(provider.name).toBe("device");
    await expect(provider.preflight("+14075550142")).resolves.toEqual({ ok: true });
    await expect(provider.placeCall({ phone: "+14075550142", onStatus: () => {} })).resolves.toEqual(
      { ok: true },
    );
  });

  it("hangs up without error even though the OS owns the call", async () => {
    await expect(getCallProvider().endCall()).resolves.toBeUndefined();
  });
});

describe("the Twilio provider in an unsupported environment", () => {
  it("refuses preflight rather than importing the native module", async () => {
    // Selection does not return the Twilio provider here, so reach it
    // directly — this is the path that would crash Expo Go if it ever loaded
    // the SDK eagerly.
    const { twilioProvider } = await import("@/lib/calling/twilio");

    await expect(twilioProvider.preflight("+14075550142")).resolves.toMatchObject({
      ok: false,
      code: "twilio_unavailable",
    });
  });
});
