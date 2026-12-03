import { parseCoworkerNotes } from "@/lib/imports/coworkers";
import { classifyComments, type SignalKind } from "./comments";

/**
 * Where a lead stands, for the home screen's outcome bubbles.
 *
 * A lead is counted once, in the bucket its strongest evidence puts it in. The
 * evidence is everything known about it: this app's own status and last
 * outcome, and the uploaded sheet's comments (its notes column and every
 * colleague's column, read through the shorthand in ./comments.ts). So a list
 * straight off the import already shows what the team recorded on the sheet.
 *
 * Closing evidence wins over everything else, whichever side it came from: a
 * lead someone booked or marked DNC is that, however many no-answers came
 * before it. Below that, this app's last outcome is the newest observation and
 * beats the sheet's, because the sheet's comments carry no usable timing.
 */

export const LEAD_BUCKETS = ["booked", "followUps", "rejects", "noAnswer", "voicemail", "dnc"] as const;
export type LeadBucket = (typeof LEAD_BUCKETS)[number];

export const BUCKET_LABELS: Record<LeadBucket, string> = {
  booked: "Booked",
  followUps: "Follow-ups",
  rejects: "Rejects",
  noAnswer: "No answer",
  voicemail: "Voicemail",
  dnc: "DNC",
};

export function isLeadBucket(value: unknown): value is LeadBucket {
  return typeof value === "string" && (LEAD_BUCKETS as readonly string[]).includes(value);
}

export type BucketInput = {
  status: string;
  isDnc: boolean;
  lastOutcome: string | null;
  followUpAt: number | null;
  notes: string | null;
  coworkerNotes: string | null;
};

/** Every comment on the lead, classified: the sheet's notes and each colleague's column. */
export function leadSignals(lead: Pick<BucketInput, "notes" | "coworkerNotes">) {
  return classifyComments([lead.notes, ...Object.values(parseCoworkerNotes(lead.coworkerNotes))]);
}

/**
 * Comments that record a dial: everything except "mailer" (not a phone
 * outcome) and notes nobody can read. Used to count the team's calls.
 */
export function isDialSignal(kind: SignalKind): boolean {
  return kind !== "neutral" && kind !== "unknown";
}

/** Statuses and comment kinds that close a lead without fitting a bubble. */
const CLOSED_ELSEWHERE = new Set<string>([
  "wrong_number",
  "bad_number",
  "disconnected",
  "not_in_service",
  "deceased",
]);

export function bucketForLead(lead: BucketInput): LeadBucket | null {
  const kinds = new Set<SignalKind>(leadSignals(lead).map((signal) => signal.kind));

  if (lead.isDnc || lead.status === "dnc" || kinds.has("dnc")) return "dnc";
  if (lead.status === "sale" || kinds.has("appointment")) return "booked";
  if (lead.status === "not_interested" || kinds.has("not_interested")) return "rejects";
  if (CLOSED_ELSEWHERE.has(lead.status) || [...kinds].some((kind) => CLOSED_ELSEWHERE.has(kind))) {
    return null;
  }
  if (lead.followUpAt !== null || lead.status === "follow_up") return "followUps";

  // Our own last call is newer than anything on the sheet.
  if (lead.lastOutcome) {
    if (lead.lastOutcome === "voicemail") return "voicemail";
    if (lead.lastOutcome === "no_answer") return "noAnswer";
    return null;
  }

  if (kinds.has("voicemail_left") || kinds.has("voicemail_full")) return "voicemail";
  if (kinds.has("no_answer") || kinds.has("rings_thru")) return "noAnswer";
  return null;
}
