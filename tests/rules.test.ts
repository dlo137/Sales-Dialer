import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_ATTEMPTS,
  checkEligibility,
  isEligible,
  resolveAfterAttempt,
  scheduleRetry,
  shouldRetryLead,
} from "@/lib/dialing/rules";

/**
 * The two-attempt guarantee, pinned. These are the rules the spec calls out
 * explicitly, so they get direct, readable assertions.
 */

const NOW = 1_700_000_000;

function lead(overrides: Partial<Parameters<typeof checkEligibility>[0]> = {}) {
  return {
    attemptCount: 0,
    status: "new",
    phoneE164: "+14075551212",
    isDnc: false,
    isArchived: false,
    isSuppressed: false,
    nextAttemptAt: null,
    lastOutcome: null,
    ...overrides,
  };
}

describe("default configuration", () => {
  it("caps automatic attempts at exactly 2", () => {
    expect(DEFAULT_MAX_ATTEMPTS).toBe(2);
  });
});

describe("attempt rules", () => {
  it("0 attempts is eligible", () => {
    expect(isEligible(lead({ attemptCount: 0 }), 2, NOW)).toBe(true);
  });

  it("1 attempt + no answer is eligible for one retry", () => {
    const result = checkEligibility(
      lead({ attemptCount: 1, status: "attempted", lastOutcome: "no_answer" }),
      2,
      NOW,
    );
    expect(result.eligible).toBe(true);
  });

  it("1 attempt + busy is eligible for one retry", () => {
    expect(
      isEligible(lead({ attemptCount: 1, status: "attempted", lastOutcome: "busy" }), 2, NOW),
    ).toBe(true);
  });

  it("1 attempt + failed connection is eligible for one retry", () => {
    expect(
      isEligible(lead({ attemptCount: 1, status: "attempted", lastOutcome: "other" }), 2, NOW),
    ).toBe(true);
  });

  it("2 attempts is NOT eligible — attempt #3 never happens", () => {
    const result = checkEligibility(
      lead({ attemptCount: 2, status: "attempted", lastOutcome: "no_answer" }),
      2,
      NOW,
    );
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe("max_attempts");
  });

  it("a lead parked at max_attempts stays out of the queue", () => {
    const result = checkEligibility(lead({ attemptCount: 2, status: "max_attempts" }), 2, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe("max_attempts");
  });
});

describe("answered leads", () => {
  it("answered is not automatically redialed", () => {
    const result = checkEligibility(
      lead({ attemptCount: 1, status: "answered", lastOutcome: "answered" }),
      2,
      NOW,
    );
    expect(result.eligible).toBe(false);
  });

  it.each(["answered", "interested", "follow_up", "not_interested", "sale", "wrong_number", "bad_number", "disconnected", "dnc"] as const)(
    "%s never schedules another automatic attempt",
    (outcome) => {
      expect(shouldRetryLead(outcome, 1, 2)).toBe(false);
    },
  );

  it.each(["no_answer", "voicemail", "busy", "other"] as const)(
    "%s retries once, then stops",
    (outcome) => {
      expect(shouldRetryLead(outcome, 1, 2)).toBe(true);
      expect(shouldRetryLead(outcome, 2, 2)).toBe(false);
    },
  );
});

describe("do not call", () => {
  it("a DNC lead is never eligible, even with attempts remaining", () => {
    const result = checkEligibility(lead({ isDnc: true, attemptCount: 0 }), 2, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe("dnc");
  });
});

describe("suppression", () => {
  it("a suppressed phone is never eligible", () => {
    const result = checkEligibility(lead({ isSuppressed: true }), 2, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe("suppressed");
  });
});

describe("invalid phone", () => {
  it("a lead without a normalized number is never called", () => {
    const result = checkEligibility(lead({ phoneE164: null }), 2, NOW);
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe("invalid_phone");
  });

  it("an empty string is treated as no number", () => {
    expect(isEligible(lead({ phoneE164: "" }), 2, NOW)).toBe(false);
  });
});

describe("archived leads", () => {
  it("an archived lead is never eligible", () => {
    expect(checkEligibility(lead({ isArchived: true }), 2, NOW).reason).toBe("archived");
  });
});

describe("future retry scheduling", () => {
  it("next_attempt_at in the future is not yet eligible", () => {
    const result = checkEligibility(
      lead({ attemptCount: 1, status: "attempted", lastOutcome: "no_answer", nextAttemptAt: NOW + 600 }),
      2,
      NOW,
    );
    expect(result.eligible).toBe(false);
    expect(result.reason).toBe("scheduled_later");
  });

  it("next_attempt_at in the past is eligible again", () => {
    expect(
      isEligible(
        lead({ attemptCount: 1, status: "attempted", lastOutcome: "no_answer", nextAttemptAt: NOW - 1 }),
        2,
        NOW,
      ),
    ).toBe(true);
  });

  it("scheduleRetry pushes the retry out by the configured delay", () => {
    expect(scheduleRetry(900, NOW)).toBe(NOW + 900);
  });
});

describe("resolveAfterAttempt", () => {
  it("no answer on attempt 1 schedules a retry", () => {
    const result = resolveAfterAttempt({
      outcome: "no_answer",
      attemptCount: 1,
      maxAttempts: 2,
      retryDelaySeconds: 900,
      nowSeconds: NOW,
    });
    expect(result.retry).toBe(true);
    expect(result.nextAttemptAt).toBe(NOW + 900);
    expect(result.status).toBe("attempted");
  });

  it("no answer on attempt 2 closes the lead out at max_attempts", () => {
    const result = resolveAfterAttempt({
      outcome: "no_answer",
      attemptCount: 2,
      maxAttempts: 2,
      nowSeconds: NOW,
    });
    expect(result.retry).toBe(false);
    expect(result.nextAttemptAt).toBeNull();
    expect(result.status).toBe("max_attempts");
  });

  it("answered on attempt 1 stops the retry cycle immediately", () => {
    const result = resolveAfterAttempt({ outcome: "answered", attemptCount: 1, nowSeconds: NOW });
    expect(result.retry).toBe(false);
    expect(result.status).toBe("answered");
  });

  it("do not call flags the number for suppression", () => {
    const result = resolveAfterAttempt({ outcome: "dnc", attemptCount: 1, nowSeconds: NOW });
    expect(result.suppress).toBe(true);
    expect(result.status).toBe("dnc");
    expect(result.retry).toBe(false);
  });

  it("follow up asks for a date and leaves the auto queue", () => {
    const result = resolveAfterAttempt({ outcome: "follow_up", attemptCount: 1, nowSeconds: NOW });
    expect(result.requiresFollowUp).toBe(true);
    expect(result.retry).toBe(false);
  });

  it("a sale is terminal", () => {
    expect(resolveAfterAttempt({ outcome: "sale", attemptCount: 1, nowSeconds: NOW }).retry).toBe(false);
  });
});
