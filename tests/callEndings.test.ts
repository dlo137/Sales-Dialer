import { describe, expect, it } from "vitest";
import { classifyCallEnding, endingFromMessage } from "@/lib/calling/endings";

/**
 * Twilio's call-ending codes, read as what they mean.
 *
 * Most are not faults. Shown raw they read as breakage — "Request Terminated"
 * for a call nobody answered is the case that prompted this.
 */

describe("endings that are not faults", () => {
  it("reads 31487 as no answer, not an error", () => {
    // SIP 487. What our own <Dial timeout="25"> produces when the ring expires.
    const ending = classifyCallEnding(31487);
    expect(ending.kind).toBe("no_answer");
    expect(ending.fault).toBe(false);
    expect(ending.label).toBe("No answer");
    expect(ending.suggestedOutcome).toBe("no_answer");
  });

  it("reads a busy line as busy", () => {
    for (const code of [31486, 31600]) {
      const ending = classifyCallEnding(code);
      expect(ending.kind).toBe("busy");
      expect(ending.fault).toBe(false);
      expect(ending.suggestedOutcome).toBe("busy");
    }
  });

  it("reads a declined call and an unavailable phone as no fault", () => {
    expect(classifyCallEnding(31603).fault).toBe(false);
    expect(classifyCallEnding(31480).fault).toBe(false);
  });

  it("reads an unreachable number as a bad number", () => {
    for (const code of [31404, 31484, 31604]) {
      const ending = classifyCallEnding(code);
      expect(ending.kind).toBe("bad_number");
      expect(ending.suggestedOutcome).toBe("bad_number");
    }
  });
});

describe("endings that are faults", () => {
  it("treats an unknown code as a genuine failure", () => {
    const ending = classifyCallEnding(31409);
    expect(ending.kind).toBe("error");
    expect(ending.fault).toBe(true);
  });

  it("treats a missing code as a genuine failure", () => {
    expect(classifyCallEnding(undefined).fault).toBe(true);
  });
});

describe("reading an ending back off a stored message", () => {
  it("recovers the code from the message the provider wrote", () => {
    const ending = endingFromMessage("[31487] No answer — the call was cancelled before anyone picked up.");
    expect(ending?.kind).toBe("no_answer");
    expect(ending?.fault).toBe(false);
  });

  it("recovers a fault code too", () => {
    expect(endingFromMessage("[31409] Conflict")?.fault).toBe(true);
  });

  it("returns nothing when there is no message or no code", () => {
    expect(endingFromMessage(null)).toBeNull();
    expect(endingFromMessage("")).toBeNull();
    expect(endingFromMessage("something went wrong")).toBeNull();
  });
});

describe("numbers Twilio refuses to dial", () => {
  it.each(["13223", "13224", "13226", "21211"])("reads %s as a bad number, so Fast mode moves on", (code) => {
    const ending = classifyCallEnding(code);
    expect(ending.kind).toBe("bad_number");
    expect(ending.fault).toBe(false);
    expect(ending.suggestedOutcome).toBe("bad_number");
    expect(endingFromMessage(`[${code}] Dial: invalid number`)?.suggestedOutcome).toBe("bad_number");
  });
});
