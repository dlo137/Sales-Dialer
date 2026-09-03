import { describe, expect, it } from "vitest";
import { formatPhoneForDisplay, isValidPhone, parsePhone, phoneSearchKey, toE164 } from "@/lib/phone";

describe("phone normalization", () => {
  it("normalizes the spec's example to E.164", () => {
    expect(toE164("(407) 555-1212")).toBe("+14075551212");
  });

  it.each([
    ["4075551212", "+14075551212"],
    ["407-555-1212", "+14075551212"],
    ["407.555.1212", "+14075551212"],
    ["(407)555-1212", "+14075551212"],
    ["+1 407 555 1212", "+14075551212"],
    ["1-407-555-1212", "+14075551212"],
    ["  407 555 1212  ", "+14075551212"],
    ["14075551212", "+14075551212"],
  ])("normalizes %s", (input, expected) => {
    expect(toE164(input)).toBe(expected);
  });

  it("strips extensions before parsing", () => {
    expect(toE164("407-555-1212 x204")).toBe("+14075551212");
    expect(toE164("407-555-1212 ext. 9")).toBe("+14075551212");
  });

  it("keeps the original text so nothing is lost on import", () => {
    const result = parsePhone("  (407) 555-1212 x12 ");
    expect(result.raw).toBe("  (407) 555-1212 x12 ");
    expect(result.e164).toBe("+14075551212");
  });

  it("produces a display-friendly format alongside E.164", () => {
    expect(parsePhone("4075551212").display).toBe("(407) 555-1212");
    expect(formatPhoneForDisplay("+14075551212")).toBe("(407) 555-1212");
  });

  it("falls back to the raw value when a number cannot be normalized", () => {
    expect(formatPhoneForDisplay(null, "call the front desk")).toBe("call the front desk");
  });
});

describe("phone validation", () => {
  it.each([
    ["", "empty"],
    ["   ", "whitespace"],
    ["123", "too few digits"],
    ["abc-def-ghij", "letters only"],
    ["0000000000", "invalid area code"],
    ["1234567890123456789", "too many digits"],
    ["N/A", "placeholder text"],
    ["-", "punctuation only"],
  ])("rejects %s (%s)", (input) => {
    expect(isValidPhone(input)).toBe(false);
    expect(toE164(input)).toBeNull();
  });

  it("gives a human-readable reason for rejection", () => {
    expect(parsePhone("").reason).toBe("Missing phone number");
    expect(parsePhone("123").reason).toBe("Too few digits");
  });

  it("rejects a number Excel mangled into scientific notation", () => {
    expect(isValidPhone("4.07555e+09")).toBe(false);
  });

  it("accepts a valid international number", () => {
    expect(toE164("+44 20 7946 0958")).toBe("+442079460958");
  });
});

describe("phoneSearchKey", () => {
  it("reduces any format to digits for matching", () => {
    expect(phoneSearchKey("(407) 555-1212")).toBe("4075551212");
    expect(phoneSearchKey("+1 407 555 1212")).toBe("14075551212");
  });
});
