import { afterEach, describe, expect, it } from "vitest";
import { NativeModules } from "react-native";
import { getCallProvider, isTwilioNativeAvailable } from "@/lib/calling";

/**
 * Provider selection, against the real selector.
 *
 * The decision is made from the native module registry, which is exactly what
 * separates Expo Go from a development build. The test stub for `react-native`
 * ships an empty registry — the Expo Go case — so adding and removing a fake
 * native module here reproduces both builds without any native code.
 */

const MODULE_KEY = "TwilioVoiceReactNative";

function pretendNativeBuild() {
  NativeModules[MODULE_KEY] = { connect: () => undefined };
}

afterEach(() => {
  delete NativeModules[MODULE_KEY];
});

describe("choosing how a call is carried", () => {
  it("uses the device dialer when the Twilio module is absent", () => {
    expect(isTwilioNativeAvailable()).toBe(false);
    expect(getCallProvider().name).toBe("device");
  });

  it("uses Twilio once the native module is linked in", () => {
    pretendNativeBuild();

    expect(isTwilioNativeAvailable()).toBe(true);
    expect(getCallProvider().name).toBe("twilio");
  });

  it("re-checks each time, so a reload cannot strand a stale provider", () => {
    expect(getCallProvider().name).toBe("device");
    pretendNativeBuild();
    expect(getCallProvider().name).toBe("twilio");
    delete NativeModules[MODULE_KEY];
    expect(getCallProvider().name).toBe("device");
  });
});

describe("the device provider", () => {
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
    // Selection returns the device provider here, so reach the Twilio one
    // directly — this is the path that would crash Expo Go if it ever loaded
    // the SDK eagerly.
    const { twilioProvider } = await import("@/lib/calling/twilio");

    await expect(twilioProvider.preflight("+14075550142")).resolves.toMatchObject({
      ok: false,
      code: "twilio_unavailable",
    });
  });
});
