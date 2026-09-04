import type { CallProvider, PlacedCall, PreflightResult } from "./types";

/**
 * The provider for a native build where Twilio should work but does not.
 *
 * It refuses instead of dialing. Handing such a build to `tel:` is what hid
 * this problem in the first place: the call left the app, nothing was tracked,
 * and the screen looked like it had worked. Failing here keeps the attempt
 * rules intact — `startCall` rolls back on a failed preflight — and puts the
 * real reason in front of the user.
 */
export function unavailableProvider(reason: string): CallProvider {
  return {
    name: "unavailable",

    async preflight(): Promise<PreflightResult> {
      return { ok: false, code: "twilio_unavailable", message: reason };
    },

    async placeCall(): Promise<PlacedCall> {
      return { ok: false, code: "twilio_unavailable", message: reason };
    },

    async endCall(): Promise<void> {
      // Nothing was ever placed.
    },
  };
}
