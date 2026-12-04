/**
 * The shorthand a shared call sheet is written in.
 *
 * Leads worked by a team arrive carrying somebody's notes — "BUSY", "vm full",
 * "NT IN SVC" — in a comments column, in a column per person, or both. This
 * module is the one place that says what that shorthand means.
 *
 * Two rules govern everything here:
 *
 *   - Matching is on the whole comment, never a substring, and only against
 *     the vocabulary below. Anything unrecognised is `unknown`, which ranks as
 *     neutral. Guessing that "nn" or "Margaruite" means something would put
 *     invented outcomes into someone else's record, and an invented outcome is
 *     worse than no outcome.
 *   - Nothing here reads a date. The comments carry no reliable timing, so
 *     "latest" is not a question this data can answer — a lead's notes are
 *     weighed as a set, not as a sequence.
 */

/**
 * What a comment says happened. These describe the observation; what each one
 * is worth to the queue is ./priority.ts's business.
 */
export type SignalKind =
  /** Line engaged, or a fast busy. */
  | "busy"
  /** Rang normally, so the number is live and connected. */
  | "rings_thru"
  /** Dialed, rang out, nobody picked up — "na", "x". */
  | "no_answer"
  /** Says nothing about the phone line — "mailer", a blank cell. */
  | "neutral"
  /** A mailbox answered and took a message: a machine picks up this number. */
  | "voicemail_left"
  /** A mailbox answered and could not even take a message. */
  | "voicemail_full"
  /** The call was ended from the other end. */
  | "hung_up"
  /** Recognised as a comment, not recognised as a meaning. */
  | "unknown"
  /* ---- Below here: someone has closed this lead out. Never dial again. ---- */
  | "dnc"
  | "not_interested"
  | "bad_number"
  | "not_in_service"
  /** The contact has died. A closing reason of its own, not a number problem. */
  | "deceased"
  /** Already booked by a teammate. Not a lead any more. */
  | "appointment";

/**
 * The vocabulary, keyed by normalized comment.
 *
 * Keys are what {@link commentKey} produces: lower case, no spaces, no
 * punctuation. So one entry covers "VM LEFT", "vm left", "Vm-Left" and
 * "vmleft" without listing any of them twice.
 */
const VOCABULARY: Record<string, SignalKind> = {
  // A line in use, or a fast busy. Kept together: the team sheet has too few
  // fast busies (about 30) to tell them apart.
  busy: "busy",
  fastbz: "busy",
  fastbusy: "busy",
  busydial: "busy",
  // "Bi", "Bi #" and "BI #" all land here: the "#" goes the same way it does
  // in "bad #".
  bi: "busy",

  // Rang through normally: the number is connected and someone may pick up.
  ringsthru: "rings_thru",
  ringsthrunml: "rings_thru",

  // No answer. Confirmed by the team on 2026-09-16: on their sheets "na" and
  // "x" both mean the call rang out, not "not applicable". "N/A" normalizes to
  // the same key and so reads the same way.
  na: "no_answer",
  x: "no_answer",

  // A mail card went out. That is not a phone outcome, so it says nothing
  // about the line — but it is listed, so it reads as no signal rather than as
  // a note nobody has looked at.
  mailer: "neutral",

  // A machine answered, and the mailbox works.
  vmleft: "voicemail_left",
  lmvm: "voicemail_left",
  nmlvmname: "voicemail_left",
  vmwaynenml: "voicemail_left",
  vmdifnm: "voicemail_left",

  // A machine answered and nothing could be left.
  vmfull: "voicemail_full",
  vmfullnml: "voicemail_full",

  hangup: "hung_up",
  hungup: "hung_up",
  hu: "hung_up",

  // Closed out — do not call.
  dnc: "dnc",
  donotcall: "dnc",
  dontcall: "dnc",

  ni: "not_interested",
  notinterested: "not_interested",
  ntinterested: "not_interested",
  notint: "not_interested",
  ntint: "not_interested",
  niviaai: "not_interested",

  // "bad" and "wrong" alone are what is left of "bad #" and "wrong #" once the
  // punctuation goes; in this vocabulary neither means anything else.
  bad: "bad_number",
  badnumber: "bad_number",
  badinfo: "bad_number",
  wrong: "bad_number",
  wrongnumber: "bad_number",
  invalidnumber: "bad_number",
  disc: "bad_number",

  ntinsvc: "not_in_service",
  notinservice: "not_in_service",
  outofservice: "not_in_service",
  // Not in service, not "not interested". Confirmed by the team on 2026-09-16,
  // and it is what the 9-16 sheet shows: the callers who write "nis" also
  // write "ni", and a lead marked "nis" carries a "bad #" or "disc" from
  // someone else 13 times as often as one marked "ni".
  nis: "not_in_service",

  deceased: "deceased",

  appt: "appointment",
  appointment: "appointment",
  booked: "appointment",
};

/** Kinds that take a lead out of the calling queue for good. */
const EXCLUDING: readonly SignalKind[] = [
  "dnc",
  "not_interested",
  "bad_number",
  "not_in_service",
  "deceased",
  "appointment",
];

export function isExcludingKind(kind: SignalKind): boolean {
  return EXCLUDING.includes(kind);
}

/** How each kind reads in the UI. */
export const SIGNAL_LABELS: Record<SignalKind, string> = {
  busy: "Busy",
  rings_thru: "Rings through",
  no_answer: "No answer",
  neutral: "No signal",
  voicemail_left: "Voicemail",
  voicemail_full: "Voicemail full",
  hung_up: "Hung up",
  unknown: "Unrecognised note",
  dnc: "Do not call",
  not_interested: "Not interested",
  bad_number: "Bad number",
  not_in_service: "Not in service",
  deceased: "Deceased",
  appointment: "Appointment booked",
};

export type CommentSignal = {
  kind: SignalKind;
  /** The comment as written, for anything shown to the user. */
  raw: string;
};

/**
 * One cell can hold more than one comment — "na, vm full" is two.
 *
 * Split on the separators people put *between* shorthand. `/` is not one of
 * them: it turns up inside comments ("N/A") far more often than between them.
 */
export function splitComments(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    // A dash with space on both sides separates too — "DNC - do not call" —
    // while one inside a word ("do-not-call") is padding, left to commentKey.
    .split(/[,;\n\r|]+|\s+[-–—]\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * One comment reduced to a vocabulary key.
 *
 * Capitalisation, spacing and the punctuation people pad shorthand with all
 * come out, so "DO NOT CALL", "DoNotCall" and "do-not-call" are one comment.
 *
 * `?` is kept on purpose. A comment of "??" means whoever wrote it could not
 * tell either, and reading it as an empty cell would lose that distinction —
 * it stays an unrecognised comment, which is what it is.
 */
export function commentKey(raw: string): string {
  return raw
    .toLowerCase()
    // Separators are ./splitComments's job; these are just padding.
    .replace(/[#()[\]{}'"“”‘’.:!*_\-/\+&]/g, " ")
    .replace(/\s+/g, "");
}

/**
 * Comments already read, so the same shorthand is normalized once.
 *
 * A sheet of three thousand leads holds maybe a dozen distinct comments, and
 * the queue re-reads every callable lead each time the dialer refreshes. The
 * mapping is a pure function of the text against a fixed vocabulary, so it can
 * be remembered for the life of the process; the cap is only there so a column
 * of free prose cannot grow this without bound.
 */
const MEANINGS = new Map<string, SignalKind | null>();
const MEANING_CACHE_LIMIT = 1000;

/**
 * A booking with its time written after it: "BOOKED 12/5 2pm", "appt 12/5 @ 2".
 *
 * The one exception to whole-comment matching, and a narrow one: the comment
 * has to *start* with the word and be followed by nothing but a date and/or a
 * time. "not booked" and "booked?" do not qualify, so neither is read as a
 * booking it never was.
 */
const BOOKED_WITH_TIME =
  /^(?:booked|appt|appointment)\s*[:\-]?\s*(?:(?:on\s+)?\d{1,2}[/.\-]\d{1,2}(?:[/.\-]\d{2,4})?)?\s*(?:(?:@|at)\s*)?(?:\d{1,2}(?::\d{2})?\s*(?:am|pm|a|p)?)?\s*$/i;

function meaningOf(raw: string): SignalKind | null {
  const cached = MEANINGS.get(raw);
  if (cached !== undefined) return cached;

  if (BOOKED_WITH_TIME.test(raw.trim())) {
    if (MEANINGS.size < MEANING_CACHE_LIMIT) MEANINGS.set(raw, "appointment");
    return "appointment";
  }

  const key = commentKey(raw);
  const meaning = key ? (VOCABULARY[key] ?? "unknown") : null;
  if (MEANINGS.size < MEANING_CACHE_LIMIT) MEANINGS.set(raw, meaning);
  return meaning;
}

/**
 * What one comment says, or null when there is nothing to read.
 *
 * A cell of punctuation alone reads as nothing rather than as unknown: there
 * is no comment there to fail to understand.
 */
export function classifyComment(raw: string): CommentSignal | null {
  const meaning = meaningOf(raw);
  if (!meaning) return null;
  return { kind: meaning, raw: raw.trim() };
}

/** Every comment a lead carries, from any number of sources, classified. */
export function classifyComments(sources: (string | null | undefined)[]): CommentSignal[] {
  const signals: CommentSignal[] = [];
  for (const source of sources) {
    for (const comment of splitComments(source)) {
      const signal = classifyComment(comment);
      if (signal) signals.push(signal);
    }
  }
  return signals;
}
