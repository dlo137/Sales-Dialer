/**
 * Notes colleagues left on a shared call sheet.
 *
 * A sheet worked by several people carries a column each, headed by their
 * initials, holding their own shorthand — "na", "nis", "bn". Those columns map
 * to no lead field, so they used to be dropped on import, taking with them the
 * only record of who had already tried this person and how it went.
 *
 * They are kept verbatim, and nothing here interprets them: the shorthand is
 * theirs, not this app's. ../dialing/comments.ts is the one place that reads a
 * meaning out of it, for ranking the queue, and it only recognises the terms
 * the team actually uses — anything else ranks as neutral rather than being
 * given a meaning it never had.
 */

/**
 * A header that reads as somebody's initials.
 *
 * Two to four letters and nothing else. Long enough to exclude a stray blank
 * column, short enough that a real field name like "Notes" or "City" cannot
 * match — those are claimed by the field mapping first anyway.
 */
const INITIALS = /^[A-Za-z]{2,4}$/;

export function looksLikeInitials(header: string): boolean {
  return INITIALS.test(header.trim());
}

/**
 * A sheet-wide call result column: "Status", "Disposition", "Call Result".
 *
 * Same shorthand as the initials columns ("na", "booked", "dnc"), just not
 * signed by anyone. Dropping it lost exactly the information that should take
 * a booked or do-not-call lead out of the queue, so it is kept the same way,
 * under its own header.
 */
const RESULT_HEADERS = new Set([
  "status",
  "lead status",
  "call status",
  "disposition",
  "last disposition",
  "call disposition",
  "result",
  "call result",
  "last result",
  "outcome",
  "call outcome",
  "last outcome",
]);

export function looksLikeResultColumn(header: string): boolean {
  const norm = header
    .toLowerCase()
    .replace(/[_\-.#]/g, " ")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return RESULT_HEADERS.has(norm);
}

/** A column whose cells are team call notes, kept with the lead. */
export function isTeamNoteColumn(header: string): boolean {
  return looksLikeInitials(header) || looksLikeResultColumn(header);
}

/**
 * Pull colleague columns out of one sheet row.
 *
 * `mapped` is the set of headers the field mapping has already claimed, so a
 * column doing a real job is never treated as somebody's initials.
 */
export function collectCoworkerNotes(
  row: Record<string, unknown>,
  mapped: ReadonlySet<string>,
): Record<string, string> {
  const notes: Record<string, string> = {};

  for (const [header, raw] of Object.entries(row)) {
    if (mapped.has(header)) continue;
    if (!isTeamNoteColumn(header)) continue;
    if (raw === null || raw === undefined) continue;

    const value = String(raw).trim();
    if (!value) continue;

    notes[header.trim().toUpperCase()] = value;
  }

  return notes;
}

/** Stored as JSON; anything unreadable is treated as no notes at all. */
export function parseCoworkerNotes(stored: string | null | undefined): Record<string, string> {
  if (!stored) return {};
  try {
    const parsed = JSON.parse(stored);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

    const notes: Record<string, string> = {};
    for (const [who, note] of Object.entries(parsed)) {
      if (typeof note === "string" && note.trim()) notes[who] = note;
    }
    return notes;
  } catch {
    return {};
  }
}

/**
 * A stable colour per person, so the same initials look the same on every lead.
 *
 * Derived from the initials rather than assigned in order: a colleague keeps
 * their colour whichever leads they happen to appear on.
 */
export function coworkerColor(initials: string, palette: string[]): string {
  let hash = 0;
  for (let i = 0; i < initials.length; i++) {
    hash = (hash * 31 + initials.charCodeAt(i)) >>> 0;
  }
  return palette[hash % palette.length];
}
