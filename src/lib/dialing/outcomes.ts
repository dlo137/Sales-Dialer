/**
 * Call dispositions and what each one means for the automatic retry queue.
 *
 * Every retry decision in the app reads from this table — nothing else is
 * allowed to encode "should we call this person again?". Keeping it in one
 * place is what makes the two-attempt guarantee auditable.
 */

export const OUTCOMES = [
  "answered",
  "interested",
  "follow_up",
  "not_interested",
  "no_answer",
  "voicemail",
  "busy",
  "wrong_number",
  "bad_number",
  "disconnected",
  "dnc",
  "sale",
  "other",
] as const;

export type Outcome = (typeof OUTCOMES)[number];

export const LEAD_STATUSES = [
  "new",
  "attempted",
  "answered",
  "interested",
  "follow_up",
  "not_interested",
  "wrong_number",
  "bad_number",
  "disconnected",
  "dnc",
  "sale",
  "completed",
  "max_attempts",
] as const;

export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const TEMPERATURES = ["hot", "warm", "cold", "unclassified"] as const;
export type Temperature = (typeof TEMPERATURES)[number];

/**
 * What a lead is until someone says otherwise.
 *
 * Cold rather than unclassified: an unworked lead is a cold lead, and starting
 * there means the dialer opens with a temperature already selected instead of
 * asking the user to state the obvious on every single call. "None" stays
 * available for deliberately clearing one.
 */
export const DEFAULT_TEMPERATURE: Temperature = "cold";

export type OutcomeDefinition = {
  value: Outcome;
  label: string;
  /** A human actually spoke with the lead. Drives the "Contacts Reached" stat. */
  reached: boolean;
  /**
   * Eligible for another automatic attempt, assuming max_attempts allows it.
   * False here means the lead leaves the queue for good.
   */
  retryable: boolean;
  /** Status the lead moves to once this outcome is recorded. */
  status: LeadStatus;
  /** Pressing this also adds the number to the global suppression list. */
  suppress?: boolean;
  /** Prompts for a follow-up date in the dialer. */
  requiresFollowUp?: boolean;
  tone: "positive" | "neutral" | "negative";
  /** Optional 1-3 keyboard shortcut, per the dialer shortcuts. */
  shortcut?: string;
};

export const OUTCOME_DEFINITIONS: Record<Outcome, OutcomeDefinition> = {
  answered: {
    value: "answered",
    label: "Answered",
    reached: true,
    retryable: false,
    status: "answered",
    tone: "positive",
    shortcut: "1",
  },
  interested: {
    value: "interested",
    label: "Interested",
    reached: true,
    retryable: false,
    status: "interested",
    tone: "positive",
  },
  follow_up: {
    value: "follow_up",
    label: "Follow Up",
    reached: true,
    retryable: false,
    status: "follow_up",
    requiresFollowUp: true,
    tone: "positive",
  },
  not_interested: {
    value: "not_interested",
    label: "Not Interested",
    reached: true,
    retryable: false,
    status: "not_interested",
    tone: "negative",
  },
  no_answer: {
    value: "no_answer",
    label: "No Answer",
    reached: false,
    retryable: true,
    status: "attempted",
    tone: "neutral",
    shortcut: "2",
  },
  voicemail: {
    value: "voicemail",
    label: "Voicemail",
    reached: false,
    retryable: true,
    status: "attempted",
    tone: "neutral",
    shortcut: "3",
  },
  busy: {
    value: "busy",
    label: "Busy",
    reached: false,
    retryable: true,
    status: "attempted",
    tone: "neutral",
  },
  wrong_number: {
    value: "wrong_number",
    label: "Wrong Number",
    reached: true,
    retryable: false,
    status: "wrong_number",
    tone: "negative",
  },
  // Distinct from wrong_number, where a real person answered and simply is not
  // the lead: here the number itself is unusable — misdialled digits, a bad
  // import, or nothing on the other end — so nobody was reached and there is
  // nothing to gain from calling it again.
  bad_number: {
    value: "bad_number",
    label: "Bad Number",
    reached: false,
    retryable: false,
    status: "bad_number",
    tone: "negative",
  },
  disconnected: {
    value: "disconnected",
    label: "Disconnected",
    reached: false,
    retryable: false,
    status: "disconnected",
    tone: "negative",
  },
  dnc: {
    value: "dnc",
    label: "Do Not Call",
    reached: true,
    retryable: false,
    status: "dnc",
    suppress: true,
    tone: "negative",
  },
  sale: {
    value: "sale",
    label: "Sale",
    reached: true,
    retryable: false,
    status: "sale",
    tone: "positive",
  },
  other: {
    value: "other",
    label: "Other",
    reached: false,
    retryable: true,
    status: "attempted",
    tone: "neutral",
  },
};

export const OUTCOME_LIST: OutcomeDefinition[] = OUTCOMES.map((o) => OUTCOME_DEFINITIONS[o]);

export function isOutcome(value: unknown): value is Outcome {
  return typeof value === "string" && (OUTCOMES as readonly string[]).includes(value);
}

export function outcomeDefinition(value: Outcome): OutcomeDefinition {
  return OUTCOME_DEFINITIONS[value];
}

/**
 * Statuses that permanently remove a lead from the automatic queue, regardless
 * of how many attempts it has left.
 */
export const TERMINAL_STATUSES: readonly LeadStatus[] = [
  "answered",
  "interested",
  "follow_up",
  "not_interested",
  "wrong_number",
  "bad_number",
  "disconnected",
  "dnc",
  "sale",
  "completed",
  "max_attempts",
];

export function isTerminalStatus(status: string): boolean {
  return (TERMINAL_STATUSES as readonly string[]).includes(status);
}

/** Outcomes an unattended provider result maps to when the user never picks one. */
export function outcomeForCallState(state: string): Outcome | null {
  switch (state) {
    case "NO_ANSWER":
      return "no_answer";
    case "BUSY":
      return "busy";
    case "FAILED":
    case "CANCELED":
      return "other";
    default:
      return null;
  }
}

/**
 * Terminal statuses as a SQL literal list, for the handful of correlated
 * subqueries that have to be written as raw SQL. Safe to inline: every value
 * is a hard-coded constant from this file, never user input.
 */
export const TERMINAL_STATUS_SQL = `(${TERMINAL_STATUSES.map((s) => `'${s}'`).join(",")})`;
