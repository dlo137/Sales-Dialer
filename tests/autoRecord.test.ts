import { describe, expect, it } from "vitest";
import { classifyCallEnding, endingFromMessage } from "@/lib/calling/endings";
import { planNextAction } from "@/lib/dialing/rules";

/**
 * Unattended dialing.
 *
 * The queue only advances once an outcome exists, so a call nobody answered
 * has to record itself or the session stops dead between every pair of calls.
 * These cover the decision the dialer makes on the user's behalf: which
 * endings map to an outcome, and what the queue does next with it.
 */

describe("which endings can be recorded without asking", () => {
  it("maps the endings a machine can be sure about", () => {
    expect(classifyCallEnding(31487).suggestedOutcome).toBe("no_answer");
    expect(classifyCallEnding(31480).suggestedOutcome).toBe("no_answer");
    expect(classifyCallEnding(31603).suggestedOutcome).toBe("no_answer");
    expect(classifyCallEnding(31486).suggestedOutcome).toBe("busy");
    expect(classifyCallEnding(31404).suggestedOutcome).toBe("bad_number");
  });

  it("suggests nothing for a genuine fault, so the user is asked", () => {
    // An unexplained failure is not a disposition; a person decides.
    expect(classifyCallEnding(31409).suggestedOutcome).toBeUndefined();
    expect(classifyCallEnding(undefined).suggestedOutcome).toBeUndefined();
  });

  it("reads the suggestion off a stored attempt message", () => {
    const ending = endingFromMessage("[31487] No answer — the call was cancelled.");
    expect(ending?.suggestedOutcome).toBe("no_answer");
  });
});

describe("what the queue does with an auto-recorded outcome", () => {
  const lead = { primaryAttempts: 1, secondaryAttempts: 0, hasSecondary: true, maxAttempts: 2 };

  it("redials the same number after the first no answer", () => {
    expect(planNextAction({ ...lead, outcome: "no_answer" })).toMatchObject({
      kind: "retry",
      line: "primary",
    });
  });

  it("redials after a busy signal too", () => {
    expect(planNextAction({ ...lead, outcome: "busy" })).toMatchObject({
      kind: "retry",
      line: "primary",
    });
  });

  it("moves to the alternate after the second no answer", () => {
    expect(planNextAction({ ...lead, outcome: "no_answer", primaryAttempts: 2 })).toMatchObject({
      kind: "retry",
      line: "secondary",
    });
  });

  it("moves to the next person once both numbers are spent", () => {
    expect(
      planNextAction({ ...lead, outcome: "no_answer", primaryAttempts: 2, secondaryAttempts: 1 }),
    ).toMatchObject({ kind: "next_lead" });
  });

  it("stops working a lead whose number does not exist", () => {
    // bad_number is terminal, so an auto-recorded one must not keep dialing.
    expect(planNextAction({ ...lead, outcome: "bad_number", primaryAttempts: 1 })).toMatchObject({
      kind: "next_lead",
    });
  });
});
