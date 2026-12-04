import {
  AsYouType,
  parsePhoneNumberFromString,
  type CountryCode,
  type PhoneNumber,
} from "libphonenumber-js";

export type PhoneParseResult = {
  /** E.164 form, e.g. +14075551212. Null when the number is unusable. */
  e164: string | null;
  /** Human-friendly form, e.g. (407) 555-1212. Falls back to the raw input. */
  display: string;
  /** Untouched original text, so nothing from an import is ever lost. */
  raw: string;
  valid: boolean;
  /** Set when invalid — safe to show in the UI. */
  reason?: string;
};

/**
 * Region used when a number has no country code. Settable at startup from the
 * stored settings, so it is a module variable rather than an env var.
 */
let defaultRegion: CountryCode = "US";

export function setDefaultPhoneRegion(region: string) {
  const value = region.trim().toUpperCase();
  if (value.length === 2) defaultRegion = value as CountryCode;
}

export function getDefaultPhoneRegion(): CountryCode {
  return defaultRegion;
}

/**
 * Common spreadsheet junk that is never part of a number: extension markers,
 * labels, and trailing notes. We cut the string at the first of these so
 * "407-555-1212 x204" still normalizes.
 */
const EXTENSION_SPLIT = /\b(?:extension|ext|ex|x)\.?\s*\d+/i;

/**
 * Excel shows a long number as 9.10555E+09 and a CSV saved from it keeps that
 * text, with the last digits gone for good. Reject it rather than guess them.
 */
const SCIENTIFIC = /^[+-]?\d+(?:\.\d+)?e[+-]?\d+$/i;

/**
 * Numbers that must never be dialed, whatever a sheet says: emergency lines,
 * with or without a country code in front.
 */
const EMERGENCY = new Set(["911", "1911", "112", "999", "000", "0000"]);

function stripNoise(input: string): string {
  let value = input.trim();
  // A CSV written for Excel wraps numbers as ="9105550100" to keep them text.
  value = value.replace(/^=\s*"(.*)"$/, "$1").trim();
  value = value.split(EXTENSION_SPLIT)[0] ?? value;
  // Drop everything except digits, a leading +, and separators libphonenumber
  // understands. Letters (vanity numbers) are intentionally not translated.
  value = value.replace(/[^\d+().\-\s]/g, " ").trim();
  // An international dialing prefix written out: 00 (most of the world) or
  // 011 (North America) means the same as a leading +.
  value = value.replace(/^(?:00|011)[\s.\-]*(?=[1-9])/, "+");
  return value;
}

/**
 * Split a cell holding more than one number — "910-555-0111 / 910-555-0112".
 *
 * Only splits where every piece is itself long enough to be a number, so a
 * single number written with slashes or commas is left whole.
 */
export function splitPhoneCell(input: string): string[] {
  const value = input.trim();
  if (!value) return [];
  const pieces = value
    .split(/\s*(?:[\/,;|&\n\r]|\bor\b|\band\b)\s*/i)
    .map((piece) => piece.trim())
    .filter(Boolean);
  if (pieces.length < 2) return [value];
  const long = pieces.every((piece) => piece.replace(/\D/g, "").length >= 7);
  return long ? pieces : [value];
}

/**
 * Normalize any user- or spreadsheet-supplied phone string.
 *
 * This is the single place phone parsing happens: imports, manual edits and the
 * pre-dial safety check all route through it, so a number that reaches the
 * dialer is always E.164.
 */
export function parsePhone(input: unknown, region: CountryCode = defaultRegion): PhoneParseResult {
  const raw = input === null || input === undefined ? "" : String(input);
  const trimmed = raw.trim();

  if (!trimmed) {
    return { e164: null, display: "", raw, valid: false, reason: "Missing phone number" };
  }

  if (SCIENTIFIC.test(trimmed)) {
    return {
      e164: null,
      display: trimmed,
      raw,
      valid: false,
      reason: "Shortened by Excel (scientific notation) — format the column as text and export again",
    };
  }

  const cleaned = stripNoise(trimmed);
  const digits = cleaned.replace(/\D/g, "");

  if (EMERGENCY.has(digits)) {
    return { e164: null, display: trimmed, raw, valid: false, reason: "Emergency number — never dialed" };
  }
  // Letters alongside real digits: a vanity number ("555-CALL") or a note.
  if (/[a-z]/i.test(trimmed.split(EXTENSION_SPLIT)[0] ?? "") && digits.length >= 3) {
    return { e164: null, display: trimmed, raw, valid: false, reason: "Letters in the number" };
  }

  if (digits.length < 7) {
    return { e164: null, display: trimmed, raw, valid: false, reason: "Too few digits" };
  }
  if (digits.length > 15) {
    return { e164: null, display: trimmed, raw, valid: false, reason: "Too many digits" };
  }

  let parsed: PhoneNumber | undefined;
  try {
    parsed = parsePhoneNumberFromString(cleaned, region);
    // A bare 10/11-digit string without punctuation sometimes needs the explicit
    // + form to parse as international.
    if (!parsed && cleaned.startsWith("+")) {
      parsed = parsePhoneNumberFromString(cleaned);
    }
  } catch {
    parsed = undefined;
  }

  if (!parsed) {
    return { e164: null, display: trimmed, raw, valid: false, reason: "Unrecognized phone format" };
  }
  if (!parsed.isValid()) {
    return { e164: null, display: trimmed, raw, valid: false, reason: "Not a valid phone number" };
  }

  return {
    e164: parsed.number,
    display: parsed.formatNational() || parsed.formatInternational(),
    raw,
    valid: true,
  };
}

/** Convenience wrapper: E.164 string or null. */
export function toE164(input: unknown, region: CountryCode = defaultRegion): string | null {
  return parsePhone(input, region).e164;
}

export function isValidPhone(input: unknown, region: CountryCode = defaultRegion): boolean {
  return parsePhone(input, region).valid;
}

/**
 * Render a stored number for display. Accepts E.164 or an already-formatted
 * fallback so the UI never shows an empty cell for an unparseable import.
 */
export function formatPhoneForDisplay(e164: string | null | undefined, fallback?: string | null): string {
  if (!e164) return fallback?.trim() ?? "";
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed) return fallback?.trim() || e164;
  return parsed.formatNational() || parsed.formatInternational() || e164;
}

/**
 * Format a number while it is still being typed: "4075" reads "(407) 5",
 * "+4420" reads "+44 20". Keypad symbols (* and #) aren't phone numbers, so
 * input carrying them comes back as typed.
 */
export function formatAsYouType(input: string, region: CountryCode = defaultRegion): string {
  if (!input || /[*#]/.test(input)) return input;
  return new AsYouType(region).input(input);
}

/** Digits only— handy for search matching against messy user input. */
export function phoneSearchKey(input: string): string {
  return input.replace(/\D/g, "");
}
