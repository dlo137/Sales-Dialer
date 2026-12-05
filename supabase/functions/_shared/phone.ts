import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";

/**
 * Profile phone numbers to E.164, on the server.
 *
 * The same rules as the app's `parsePhone` (src/lib/phone), cut down to what a
 * person types for their own number: separators and a 00/011 prefix are
 * cleaned up, emergency numbers are refused, and the number must be valid for
 * its country, not just the right length. The tests check that both sides
 * agree on the same inputs.
 *
 * No Deno or Node APIs here: the app's tests import this file directly.
 */

const EXTENSION_SPLIT = /\b(?:extension|ext|ex|x)\.?\s*\d+/i;
const EMERGENCY = new Set(["911", "1911", "112", "999", "000", "0000"]);

export function normalizeE164(input: unknown, region = "US"): string | null {
  if (typeof input !== "string") return null;
  let value = input.trim();
  if (!value) return null;
  value = value.split(EXTENSION_SPLIT)[0] ?? value;
  if (/[a-z]/i.test(value)) return null;
  value = value.replace(/[^\d+().\-\s]/g, " ").trim();
  value = value.replace(/^(?:00|011)[\s.\-]*(?=[1-9])/, "+");

  const digits = value.replace(/\D/g, "");
  if (EMERGENCY.has(digits) || digits.length < 7 || digits.length > 15) return null;

  const country = (/^[A-Z]{2}$/.test(region.toUpperCase()) ? region.toUpperCase() : "US") as CountryCode;
  try {
    const parsed = parsePhoneNumberFromString(value, country) ?? (value.startsWith("+") ? parsePhoneNumberFromString(value) : undefined);
    return parsed && parsed.isValid() ? parsed.number : null;
  } catch {
    return null;
  }
}
