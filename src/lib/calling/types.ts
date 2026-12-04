/**
 * The seam between "an attempt was authorised" and "audio is happening".
 *
 * `services/calls.ts` owns the attempt rules — how many are allowed, what
 * counts, what gets rolled back — and knows nothing about how a call is
 * actually carried. A provider carries it: the phone's own dialer in Expo Go,
 * Twilio Voice in a native build. Both report back through the same shape, so
 * adding Twilio did not change a single rule.
 */

/**
 * Progress reported after the call is under way.
 *
 * Fields map straight onto columns of `call_attempts` that already existed for
 * exactly this purpose. Deliberately absent is `callState`: the DIALING ->
 * ENDED transition stays owned by `recordDisposition`, so a dropped call still
 * waits for the user to say what happened, as it always has.
 */
export type CallStatusUpdate = {
  /** Twilio's Call SID. Often unavailable until the call is ringing. */
  providerCallId?: string;
  providerStatus?: string;
  answeredAt?: number;
  endedAt?: number;
  /** Twilio's numeric error code, kept so a failure can be looked up. */
  errorCode?: number | string;
  errorMessage?: string;
};

export type StatusSink = (update: CallStatusUpdate) => void;

export type PreflightResult = { ok: true } | { ok: false; code: string; message: string };

export type PlacedCall =
  | { ok: true; providerCallId?: string; providerStatus?: string }
  | { ok: false; code: string; message: string };

export interface CallProvider {
  /** Written to `call_attempts.provider`. */
  readonly name: string;

  /**
   * Can this provider place a call at all, right now?
   *
   * Runs *before* the attempt row is written, so a provider that cannot dial
   * costs the lead nothing — the same guarantee `Linking.canOpenURL` gave.
   */
  preflight(phone: string): Promise<PreflightResult>;

  placeCall(args: { phone: string; onStatus: StatusSink }): Promise<PlacedCall>;

  /** Hang up, where the provider owns the audio. A no-op for the OS dialer. */
  endCall(): Promise<void>;

  /**
   * Put the call on the loudspeaker, or back on the earpiece. Only providers
   * that carry the audio themselves have it; resolves false when the output
   * could not be switched.
   */
  setSpeaker?(on: boolean): Promise<boolean>;
}
