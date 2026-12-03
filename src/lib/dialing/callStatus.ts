import { endingFromMessage } from "@/lib/calling/endings";

/**
 * Where a call is, read from what Twilio wrote on the attempt.
 *
 * Moved here from CallProgress unchanged, so anything showing a call's state
 * reads it the same way. Each phase is distinct because the three moments that
 * matter (ringing, picked up, over) must be told apart at a glance.
 */

export type CallPhase = "starting" | "ringing" | "connected" | "reconnecting" | "ended" | "failed";

export type CallStatus = {
  phase: CallPhase;
  /** Short state, e.g. "Ringing…", or for a finished call why it finished ("No answer"). */
  label: string;
  /** One line of explanation under the label. */
  detail: string;
  /**
   * Something genuinely went wrong, as opposed to an ordinary ending such as
   * no answer, busy or declined.
   */
  fault: boolean;
};

export type CallStatusInput = {
  /** True while the token is being fetched and connect() is in flight. */
  starting?: boolean;
  /** Twilio's last reported event, e.g. "ringing" / "connected". */
  providerStatus?: string | null;
  /** Set once Twilio reports the call answered. */
  answeredAt?: number | null;
  /** Set the moment the call dropped. Once present, the call is over. */
  endedAt?: number | null;
  /** Twilio's reason, as stored on the attempt. */
  errorMessage?: string | null;
};

function describeState(
  providerStatus: string | null | undefined,
  answered: boolean,
  starting: boolean,
  ended: boolean,
): { phase: CallPhase; label: string; caption: string; fault: boolean } {
  const status = (providerStatus ?? "").toLowerCase();

  if (status.includes("connectfailure")) {
    return { phase: "failed", label: "Could not connect", caption: "The call did not go through", fault: true };
  }

  // An ended call outranks every other signal. `answeredAt` stays set after a
  // call drops, so without this a finished call still read as connected.
  if (ended || status.includes("disconnected")) {
    return { phase: "ended", label: "Call ended", caption: "Record what happened below", fault: false };
  }

  if (status.includes("reconnecting")) {
    return { phase: "reconnecting", label: "Reconnecting…", caption: "The connection dropped", fault: false };
  }
  if (status.includes("connected") || answered) {
    return { phase: "connected", label: "Connected", caption: "They picked up", fault: false };
  }
  if (status.includes("ringing")) {
    return { phase: "ringing", label: "Ringing…", caption: "Their phone is ringing", fault: false };
  }
  if (starting) {
    return { phase: "starting", label: "Starting call…", caption: "Connecting to Twilio", fault: false };
  }
  return { phase: "starting", label: "Dialing…", caption: "Placing the call", fault: false };
}

export function deriveCallStatus(input: CallStatusInput): CallStatus {
  const base = describeState(
    input.providerStatus,
    Boolean(input.answeredAt),
    Boolean(input.starting),
    Boolean(input.endedAt),
  );

  /**
   * A finished call says why it finished.
   *
   * Most endings are not faults (no answer, busy, declined), so they read in
   * those words, leaving "fault" for something that genuinely went wrong.
   */
  const ending =
    base.phase === "failed" || base.phase === "ended" ? endingFromMessage(input.errorMessage) : null;

  return ending
    ? { phase: base.phase, label: ending.label, detail: ending.detail, fault: ending.fault }
    : { phase: base.phase, label: base.label, detail: base.caption, fault: base.fault };
}

/* ---------------------------------------------------------- status pill -- */

export type StatusTone = "accent" | "warning" | "danger";

/**
 * The dialer's status pill. With no call out, the session state decides
 * (READY, or PAUSED); otherwise the call's phase does.
 */
export function statusPill(status: CallStatus | null, paused: boolean): { label: string; tone: StatusTone } {
  if (!status) return paused ? { label: "PAUSED", tone: "warning" } : { label: "READY", tone: "accent" };
  switch (status.phase) {
    case "starting":
      return { label: "DIALING", tone: "accent" };
    case "ringing":
      return { label: "RINGING", tone: "accent" };
    case "connected":
      return { label: "CONNECTED", tone: "accent" };
    case "reconnecting":
      return { label: "RECONNECTING", tone: "warning" };
    case "ended":
      return { label: "CALL ENDED", tone: status.fault ? "danger" : "accent" };
    case "failed":
      return { label: "FAILED", tone: "danger" };
  }
}

/**
 * Seconds for the call timer, as CallProgress counted them: once they pick
 * up, how long they have been talking; after it ends, the talk time; before
 * that, time since the call was placed (frozen by the dialer once it ends).
 */
export function callSeconds(input: CallStatusInput, status: CallStatus | null, elapsed: number): number {
  const { answeredAt, endedAt } = input;
  if (answeredAt && !endedAt && status?.phase === "connected") {
    return Math.max(0, Math.floor(Date.now() / 1000) - answeredAt);
  }
  if (answeredAt && endedAt) return Math.max(0, endedAt - answeredAt);
  return elapsed;
}
