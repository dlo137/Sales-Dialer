/**
 * A follow-up time written in a sheet, read into a moment.
 *
 * Takes what sheets actually hold: a real Excel date (which the reader has
 * already written out as "2026-12-15 10:30"), an ISO date, or a US-style
 * "12/15/2026", "12/15/26 2pm", "12/15 2:30 PM". A date with no time means
 * 10am, the same default the app's own follow-up presets use.
 *
 * Anything else — "next week", "after the holidays" — returns null. The
 * caller keeps that text in the notes rather than guessing a date from it.
 *
 * Times are local: whoever wrote "2pm" meant 2pm where they were working.
 */

const DEFAULT_HOUR = 10;

/** "2pm", "2:30 PM", "14:30", "2 p" — to [hours, minutes], or null. */
function readTime(text: string): [number, number] | null {
  const match = /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm|a|p)?$/i.exec(text.trim());
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = Number(match[2] ?? "0");
  const meridiem = match[3]?.toLowerCase();
  if (minutes > 59) return null;
  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    if (meridiem.startsWith("p") && hours !== 12) hours += 12;
    if (meridiem.startsWith("a") && hours === 12) hours = 0;
  } else if (hours > 23) {
    return null;
  }
  return [hours, minutes];
}

function build(year: number, month: number, day: number, time: [number, number] | null): number | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const [hours, minutes] = time ?? [DEFAULT_HOUR, 0];
  const date = new Date(year, month - 1, day, hours, minutes, 0, 0);
  // Rejects the 31st of a 30-day month rather than rolling into the next.
  if (date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return Math.floor(date.getTime() / 1000);
}

/** Unix seconds, or null when the text is not a date. */
export function parseFollowUp(input: string | null | undefined, now: Date = new Date()): number | null {
  const text = (input ?? "").trim();
  if (!text) return null;

  // 2026-12-15, 2026-12-15 10:30, 2026-12-15T10:30:00
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](.+))?$/.exec(text);
  if (iso) {
    const time = iso[4] ? readTime(iso[4]) : null;
    if (iso[4] && !time) return null;
    return build(Number(iso[1]), Number(iso[2]), Number(iso[3]), time);
  }

  // 12/15/2026, 12-15-26, 12/15 — then an optional time, with or without "@"/"at".
  // Four-digit year first, and a space before any time, so "12/15/2026" is
  // never read as year 20 at 26 o'clock.
  const us = /^(\d{1,2})[/.\-](\d{1,2})(?:[/.\-](\d{4}|\d{2}))?(?:\s+(?:(?:@|at)\s*)?(.+))?$/i.exec(text);
  if (us) {
    const time = us[4] ? readTime(us[4]) : null;
    if (us[4] && !time) return null;
    let year = us[3] ? Number(us[3]) : now.getFullYear();
    if (us[3]?.length === 2) year += 2000;
    return build(year, Number(us[1]), Number(us[2]), time);
  }

  return null;
}
