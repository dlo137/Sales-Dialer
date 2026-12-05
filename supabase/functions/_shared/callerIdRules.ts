/**
 * The rules for per-user caller IDs, kept free of I/O so they can be tested.
 *
 * The Edge Functions read the rows, ask these functions what to do, and then
 * do it. No Deno or Node APIs here: the app's tests import this file directly.
 */

export type CallerIdStatus = "pending" | "verified" | "failed";

export type CallerIdRow = {
  user_id: string;
  phone_e164: string;
  status: CallerIdStatus;
  twilio_caller_id_sid: string | null;
};

/** What happens when nobody has a usable caller ID: refuse, or use the shared number. */
export type CallerIdFallback = "block" | "shared";

export function parseFallback(value: string | null | undefined): CallerIdFallback {
  return value?.trim().toLowerCase() === "shared" ? "shared" : "block";
}

/* ------------------------------------------------------ starting one --- */

export type StartDecision =
  /** Go ahead and ask Twilio to call the number. */
  | { kind: "verify" }
  /** Go ahead, but first take the number from another user (or from Twilio's list). */
  | { kind: "claim"; fromUserId: string | null }
  /** This user's number is already verified and current: nothing to do. */
  | { kind: "already_verified" }
  | { kind: "reject"; code: "no_profile_phone" | "shared_number" | "rate_limited"; message: string };

export const MAX_ATTEMPTS_PER_HOUR = 3;

/** True while the user has started fewer than 3 verifications in the past hour. */
export function withinRateLimit(attemptTimes: readonly number[], now: number): boolean {
  const hourAgo = now - 60 * 60 * 1000;
  return attemptTimes.filter((time) => time > hourAgo).length < MAX_ATTEMPTS_PER_HOUR;
}

/**
 * Whether a user may start verifying their profile number.
 *
 * A number held by another user can be claimed: Twilio's call proves whoever
 * answers it has the phone, which is what an anonymous user who reinstalled
 * needs to get their own number back. Until the claim is verified the other
 * user can't call out as that number either.
 */
export function decideStart(params: {
  userId: string;
  /** Normalized profile number, or null when there is none or it isn't valid. */
  phone: string | null;
  sharedCallerId: string | null;
  /** The row holding this number, whoever owns it. */
  holder: CallerIdRow | null;
  /** Whether Twilio already lists this number as a verified caller ID. */
  verifiedOnTwilio: boolean;
  attemptTimes: readonly number[];
  now: number;
}): StartDecision {
  const { userId, phone, holder } = params;
  if (!phone) {
    return { kind: "reject", code: "no_profile_phone", message: "Add your phone number first." };
  }
  if (params.sharedCallerId && phone === params.sharedCallerId) {
    return {
      kind: "reject",
      code: "shared_number",
      message: "That number belongs to the dialer itself and can't be your caller ID.",
    };
  }
  // Already done needs no new call, so it doesn't count against the limit.
  // A row of theirs that Twilio lists is verified even if the row still says
  // pending: starting always clears Twilio's entry first, so only their own
  // answered call can have put it back (the status webhook was missed).
  if (holder?.user_id === userId && params.verifiedOnTwilio) {
    return { kind: "already_verified" };
  }
  if (!withinRateLimit(params.attemptTimes, params.now)) {
    return {
      kind: "reject",
      code: "rate_limited",
      message: "Too many verification calls. Try again in an hour.",
    };
  }
  if (holder && holder.user_id !== userId) return { kind: "claim", fromUserId: holder.user_id };
  // Verified on Twilio with no owner here (or a stale row of ours): Twilio
  // won't call a number it already lists, so it is removed and re-verified.
  if (params.verifiedOnTwilio) return { kind: "claim", fromUserId: null };
  return { kind: "verify" };
}

/* -------------------------------------------------- profile changes --- */

/**
 * After the profile number changes, whether the caller ID row survives. Any
 * row for a different number goes, and its Twilio entry with it, so calling
 * needs the new number verified first.
 */
export function rowAfterPhoneChange(row: CallerIdRow | null, newPhone: string | null): "keep" | "remove" | "none" {
  if (!row) return "none";
  return row.phone_e164 === newPhone ? "keep" : "remove";
}

/* ---------------------------------------------------- placing calls --- */

export type CallerIdChoice =
  | { kind: "own"; callerId: string }
  | { kind: "shared"; callerId: string; reason: CallerIdGap }
  | { kind: "block"; reason: CallerIdGap; message: string };

export type CallerIdGap = "no_user" | "none" | "pending" | "failed" | "stale";

/**
 * Which number an outgoing call shows. Only ever read from the server's own
 * rows: a caller ID sent with the call is never looked at.
 *
 * The user's number is used only when it is verified AND still the number on
 * their profile, so changing the profile number stops it at once.
 */
export function chooseCallerId(params: {
  row: CallerIdRow | null;
  profilePhone: string | null;
  fallback: CallerIdFallback;
  sharedCallerId: string | null;
  /** False when the call couldn't be tied to a user at all. */
  hasUser: boolean;
}): CallerIdChoice {
  const { row, profilePhone } = params;
  let gap: CallerIdGap;
  if (!params.hasUser) gap = "no_user";
  else if (!row) gap = "none";
  else if (row.status !== "verified") gap = row.status;
  else if (!profilePhone || row.phone_e164 !== profilePhone) gap = "stale";
  else return { kind: "own", callerId: row.phone_e164 };

  if (params.fallback === "shared" && params.sharedCallerId) {
    return { kind: "shared", callerId: params.sharedCallerId, reason: gap };
  }
  return {
    kind: "block",
    reason: gap,
    message: "Your caller I D is not verified. Open the app and verify your number, then call again.",
  };
}

/** The user ID behind a client-originated call: `From` is `client:<identity>`. */
export function userIdFromClient(from: string | null): string | null {
  const match = /^client:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(from?.trim() ?? "");
  return match ? match[1].toLowerCase() : null;
}
