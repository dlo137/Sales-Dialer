/**
 * What Twilio's call-ending codes actually mean.
 *
 * Most of them are not faults. A dial that times out, a busy line and a
 * declined call all arrive as an "error" with a number attached, and shown raw
 * they read as though the app broke — "[31487] Request Terminated" gives no
 * clue that it simply means nobody picked up.
 *
 * Codes and wording come from Twilio's own error table, shipped in
 * @twilio/voice-errors.
 */

export type EndingKind = "no_answer" | "busy" | "declined" | "bad_number" | "error";

export type CallEnding = {
  kind: EndingKind;
  /** Short label for the call status line. */
  label: string;
  /** A sentence saying what happened, in the user's terms. */
  detail: string;
  /** True only when something actually went wrong and is worth investigating. */
  fault: boolean;
  /** The disposition this ending points at, where there is an obvious one. */
  suggestedOutcome?: "no_answer" | "busy" | "bad_number";
};

const ENDINGS: Record<string, CallEnding> = {
  // SIP 487. What our own <Dial timeout> produces when the ring runs out, and
  // also what hanging up before they answer produces.
  "31487": {
    kind: "no_answer",
    label: "No answer",
    detail: "The call was cancelled before anyone picked up — usually the ring timing out.",
    fault: false,
    suggestedOutcome: "no_answer",
  },
  "31480": {
    kind: "no_answer",
    label: "Unavailable",
    detail: "Their phone was unavailable.",
    fault: false,
    suggestedOutcome: "no_answer",
  },
  "31486": {
    kind: "busy",
    label: "Busy",
    detail: "Their line was busy.",
    fault: false,
    suggestedOutcome: "busy",
  },
  "31600": {
    kind: "busy",
    label: "Busy",
    detail: "Every destination for that number was busy.",
    fault: false,
    suggestedOutcome: "busy",
  },
  "31603": {
    kind: "declined",
    label: "Declined",
    detail: "They declined the call.",
    fault: false,
    suggestedOutcome: "no_answer",
  },
  "31404": {
    kind: "bad_number",
    label: "Invalid number",
    detail: "That number does not exist.",
    fault: false,
    suggestedOutcome: "bad_number",
  },
  "31484": {
    kind: "bad_number",
    label: "Invalid number",
    detail: "That number is malformed.",
    fault: false,
    suggestedOutcome: "bad_number",
  },
  "31604": {
    kind: "bad_number",
    label: "Invalid number",
    detail: "That number does not exist anywhere.",
    fault: false,
    suggestedOutcome: "bad_number",
  },
  // Twilio refusing the number in <Dial>. These come after the call has
  // started ringing on our side, so they used to read as an unknown fault and
  // left the dialer stuck on a lead with nothing left to try.
  "13223": {
    kind: "bad_number",
    label: "Invalid number",
    detail: "That number is not in a valid format.",
    fault: false,
    suggestedOutcome: "bad_number",
  },
  "13224": {
    kind: "bad_number",
    label: "Invalid number",
    detail: "That number can't be called. It is invalid or not supported.",
    fault: false,
    suggestedOutcome: "bad_number",
  },
  "13226": {
    kind: "bad_number",
    label: "Invalid number",
    detail: "That number has an invalid country code.",
    fault: false,
    suggestedOutcome: "bad_number",
  },
  "21211": {
    kind: "bad_number",
    label: "Invalid number",
    detail: "That number is not a valid phone number.",
    fault: false,
    suggestedOutcome: "bad_number",
  },
};

/** What a Twilio code means, or a generic fault when it is not a known ending. */
export function classifyCallEnding(code: number | string | undefined): CallEnding {
  const known = code === undefined ? undefined : ENDINGS[String(code)];
  if (known) return known;

  return {
    kind: "error",
    label: "Could not connect",
    detail: "The call did not go through.",
    fault: true,
  };
}

/**
 * Recover the ending from a stored `errorMessage`.
 *
 * Messages are written as `[code] text`, so the code can be read back out
 * without a second column to carry it.
 */
export function endingFromMessage(message: string | null | undefined): CallEnding | null {
  if (!message) return null;
  const match = /^\[(\w+)\]/.exec(message.trim());
  if (!match) return null;
  return classifyCallEnding(match[1]);
}
