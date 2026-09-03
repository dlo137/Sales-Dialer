import { Linking } from "react-native";
import type { CallProvider, PlacedCall, PreflightResult } from "./types";

/**
 * The original dialing path, unchanged: hand `tel:` to the OS and step aside.
 *
 * This is what runs in Expo Go and on any build without the Twilio native
 * module, and it is still the only path that works with no server at all. The
 * OS owns the call once it opens, so nothing can be observed about it — no
 * ringing, no answer, no hangup — which is why it reports no status updates.
 */
export const deviceProvider: CallProvider = {
  name: "device",

  async preflight(phone: string): Promise<PreflightResult> {
    const canOpen = await Linking.canOpenURL(`tel:${phone}`).catch(() => false);
    return canOpen
      ? { ok: true }
      : {
          ok: false,
          code: "no_dialer",
          message:
            "This device cannot place phone calls. Try it on a real phone rather than a simulator.",
        };
  },

  async placeCall({ phone }): Promise<PlacedCall> {
    try {
      await Linking.openURL(`tel:${phone}`);
    } catch {
      return { ok: false, code: "dialer_failed", message: "Could not open the phone dialer" };
    }
    return { ok: true };
  },

  async endCall(): Promise<void> {
    // The phone app owns the call; the app cannot hang it up.
  },
};
