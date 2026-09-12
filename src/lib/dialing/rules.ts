import { isTerminalStatus, outcomeDefinition, type Outcome } from "./outcomes";

/**
 * Pure attempt/retry rules — no database, no React, no network.
 *
 * These functions are the single source of truth for "may we dial this lead?".
 * The queue query and the pre-dial safety check both mirror them, and the test
 * suite pins the behaviour described in the spec:
 *
 *   0 attempts                  -> eligible
 *   attempt 1 + no answer/busy  -> eligible for exactly one retry
 *   attempt 2                   -> never dialed again automatically
 *   answered / DNC / sale / ... -> never dialed again automatically
 */

export type EligibilityInput = {
  attemptCount: number;
  status: string;
  lastOutcome?: string | null;
  isDnc?: boolean | null;
  isArchived?: boolean | null;
  /** Canonical E.164 number, or null when the import could not normalize it. */
  phoneE164?: string | null;
  /** True when the number appears in the global suppression list. */
  isSuppressed?: boolean;
  nextAttemptAt?: number | null;
  /**
   * Why a team comment closes this lead out, if one does — booked by a
   * colleague, not interested, a bad number.
   *
   * Passed in rather than read here: what the shorthand on a shared sheet
   * means is ./comments.ts's business, and these rules only have to honour the
   * verdict. See ./priority.ts for how it is reached.
   */
  commentExclusion?: { label: string; note: string } | null;
};

export type EligibilityResult = {
  eligible: boolean;
  /** Stable machine-readable reason, useful for the UI and for tests. */
  reason:
    | "eligible"
    | "archived"
    | "dnc"
    | "suppressed"
    | "invalid_phone"
    | "max_attempts"
    | "terminal_status"
    | "outcome_not_retryable"
    | "comment_excluded"
    | "scheduled_later";
  message?: string;
};

export const DEFAULT_MAX_ATTEMPTS = 2;

/**
 * Can this lead be dialed right now?
 *
 * `nowSeconds` is injected so the scheduling rule is testable without clock
 * games.
 */
export function checkEligibility(
  lead: EligibilityInput,
  maxAttempts: number = DEFAULT_MAX_ATTEMPTS,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): EligibilityResult {
  if (lead.isArchived) {
    return { eligible: false, reason: "archived", message: "Lead is archived" };
  }
  if (lead.isDnc) {
    return { eligible: false, reason: "dnc", message: "Lead is marked Do Not Call" };
  }
  if (lead.isSuppressed) {
    return {
      eligible: false,
      reason: "suppressed",
      message: "Number is on the suppression list",
    };
  }
  if (!lead.phoneE164) {
    return { eligible: false, reason: "invalid_phone", message: "No valid phone number" };
  }
  if (lead.commentExclusion) {
    return {
      eligible: false,
      reason: "comment_excluded",
      message: `${lead.commentExclusion.label} in the team notes ("${lead.commentExclusion.note}")`,
    };
  }
  if (isTerminalStatus(lead.status)) {
    return {
      eligible: false,
      reason: lead.status === "max_attempts" ? "max_attempts" : "terminal_status",
      message: `Lead is ${lead.status.replace(/_/g, " ")}`,
    };
  }
  if (lead.attemptCount >= maxAttempts) {
    return {
      eligible: false,
      reason: "max_attempts",
      message: `Reached the ${maxAttempts}-attempt limit`,
    };
  }
  // A previous attempt whose outcome closes the lead out (answered, sale, ...)
  // blocks retries even if the status column somehow lags behind.
  if (lead.lastOutcome) {
    const def = outcomeDefinition(lead.lastOutcome as Outcome);
    if (def && !def.retryable) {
      return {
        eligible: false,
        reason: "outcome_not_retryable",
        message: `Last outcome was ${def.label}`,
      };
    }
  }
  if (lead.nextAttemptAt && lead.nextAttemptAt > nowSeconds) {
    return {
      eligible: false,
      reason: "scheduled_later",
      message: "Retry is scheduled for later",
    };
  }
  return { eligible: true, reason: "eligible" };
}

/** Convenience boolean wrapper around {@link checkEligibility}. */
export function isEligible(
  lead: EligibilityInput,
  maxAttempts: number = DEFAULT_MAX_ATTEMPTS,
  nowSeconds?: number,
): boolean {
  return checkEligibility(lead, maxAttempts, nowSeconds).eligible;
}

/**
 * After an attempt finishes with `outcome`, should the lead come back around
 * for another automatic call?
 *
 * `attemptCount` is the count *including* the attempt that just finished.
 */
export function shouldRetryLead(
  outcome: Outcome,
  attemptCount: number,
  maxAttempts: number = DEFAULT_MAX_ATTEMPTS,
): boolean {
  const def = outcomeDefinition(outcome);
  if (!def || !def.retryable) return false;
  return attemptCount < maxAttempts;
}

/**
 * When the next attempt may happen, given a waiting period.
 *
 * Nothing in the app passes one any more. A lead is worked to exhaustion —
 * `planNextAction` keeps it on screen while either number has an attempt left
 * — so the next attempt is always due immediately, and a delay had no case
 * left where it could apply. Kept because the rule is sound and pinned by
 * tests: putting a waiting period back is a matter of passing one in.
 */
export function scheduleRetry(
  retryDelaySeconds: number,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): number {
  return nowSeconds + Math.max(0, retryDelaySeconds);
}

export type ResolutionInput = {
  outcome: Outcome;
  attemptCount: number;
  maxAttempts?: number;
  retryDelaySeconds?: number;
  nowSeconds?: number;
};

export type Resolution = {
  status: string;
  retry: boolean;
  nextAttemptAt: number | null;
  /** Number should be added to the global suppression list. */
  suppress: boolean;
  requiresFollowUp: boolean;
};

/**
 * The full "what happens to this lead now" decision, derived from the outcome
 * table plus the attempt budget. Services call this instead of re-deriving
 * status transitions.
 */
export function resolveAfterAttempt({
  outcome,
  attemptCount,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  retryDelaySeconds = 300,
  nowSeconds = Math.floor(Date.now() / 1000),
}: ResolutionInput): Resolution {
  const def = outcomeDefinition(outcome);
  const retry = shouldRetryLead(outcome, attemptCount, maxAttempts);

  // A retryable outcome that has run out of attempts parks the lead at
  // max_attempts, which is terminal — this is the guard against attempt #3.
  const status = retry ? def.status : def.retryable ? "max_attempts" : def.status;

  return {
    status,
    retry,
    nextAttemptAt: retry ? scheduleRetry(retryDelaySeconds, nowSeconds) : null,
    suppress: Boolean(def.suppress),
    requiresFollowUp: Boolean(def.requiresFollowUp),
  };
}

/** What the dialer does once an outcome has been recorded. */
export type NextAction =
  | { kind: "retry"; line: "primary" | "secondary"; reason: string }
  | { kind: "next_lead"; reason: string };

export type NextActionInput = {
  outcome: Outcome;
  /** Attempts already made on the primary number, including the one just ended. */
  primaryAttempts: number;
  /** Attempts already made on the alternate number. */
  secondaryAttempts: number;
  hasSecondary: boolean;
  maxAttempts?: number;
};

/**
 * Work a lead to exhaustion before moving on.
 *
 * The rule is: call the primary up to `maxAttempts` times, then the alternate
 * number once if there is one, then move to the next person. A reached lead —
 * answered, sold, not interested, DNC — leaves the queue immediately no matter
 * how much budget is left; only a genuine no-contact keeps working the lead.
 *
 * The alternate gets its own attempt on top of the primary budget. It is a
 * different number, so spending the primary's budget on it would mean a lead
 * with two numbers is tried fewer times on each.
 */
/**
 * Which number the next call to this lead should use, or null when both are
 * spent.
 *
 * Separate from `planNextAction` because it answers a question that has no
 * outcome attached: opening a lead that was partly worked earlier, or in an
 * earlier session, still has to resume on the right number rather than
 * starting again at the top.
 */
export function nextLineForLead({
  primaryAttempts,
  secondaryAttempts,
  hasSecondary,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
}: Omit<NextActionInput, "outcome">): "primary" | "secondary" | null {
  if (primaryAttempts < maxAttempts) return "primary";
  if (hasSecondary && secondaryAttempts === 0) return "secondary";
  return null;
}

export function planNextAction({
  outcome,
  primaryAttempts,
  secondaryAttempts,
  hasSecondary,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
}: NextActionInput): NextAction {
  const def = outcomeDefinition(outcome);

  if (!def || !def.retryable) {
    return { kind: "next_lead", reason: "The outcome ends this lead." };
  }

  const line = nextLineForLead({ primaryAttempts, secondaryAttempts, hasSecondary, maxAttempts });

  if (line === "primary") {
    return {
      kind: "retry",
      line,
      reason: `Attempt ${primaryAttempts + 1} of ${maxAttempts} on the main number.`,
    };
  }

  if (line === "secondary") {
    return {
      kind: "retry",
      line,
      reason: "No answer on the main number — trying the alternate.",
    };
  }

  return {
    kind: "next_lead",
    reason: hasSecondary
      ? "Both numbers tried."
      : `${maxAttempts} attempts made with no answer.`,
  };
}
