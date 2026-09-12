import { parseCoworkerNotes } from "@/lib/imports/coworkers";
import {
  classifyComments,
  isExcludingKind,
  SIGNAL_LABELS,
  type CommentSignal,
  type SignalKind,
} from "./comments";
import { isOutcome, outcomeDefinition, type Outcome } from "./outcomes";

/**
 * How likely a lead is to put a live person on the phone.
 *
 * The queue is ranked on evidence about the *number*, not on whether anybody
 * has written on the lead. A note saying the line was busy is the best sign in
 * this data that someone is there; a note saying the mailbox is full is the
 * worst. An untouched lead sits between the two, which is what mixes untouched
 * leads through the queue rather than banking them behind every commented lead
 * or dropping them at the end.
 *
 * Two things this deliberately does not do:
 *
 *   - It never reads a date. The notes carry no dependable timing, so a lead's
 *     comments are weighed as a set. "Latest" is not a question this data can
 *     answer, which is why `currentOutcome` names the source it is reporting
 *     instead of implying an order that is not there.
 *   - It never counts attempts into the score. The queue already runs in
 *     attempt passes — every first attempt before any second — so folding
 *     attempts into the score would have the number saying one thing while the
 *     order did another. The count is reported alongside the score instead.
 */

export type PriorityTier = "highest" | "high" | "neutral" | "lower" | "lowest" | "excluded";

export const PRIORITY_TIER_LABELS: Record<PriorityTier, string> = {
  highest: "Highest",
  high: "High",
  neutral: "Neutral",
  lower: "Lower",
  lowest: "Lowest",
  excluded: "Excluded",
};

/** An untouched lead. Everything else reads as better or worse than this. */
export const NEUTRAL_SCORE = 50;

/**
 * What one comment of each kind moves the score by.
 *
 * The gaps are what hold the tiers apart: a single busy note (90) outranks any
 * number of rings-through notes, which in turn stay clear of the neutral band
 * an untouched lead sits in.
 */
const WEIGHTS: Record<SignalKind, number> = {
  busy: 40,
  rings_thru: 25,
  neutral: 0,
  unknown: 0,
  voicemail_left: -15,
  voicemail_full: -30,
  hung_up: -30,
  // Excluding kinds never reach the arithmetic.
  dnc: 0,
  not_interested: 0,
  bad_number: 0,
  not_in_service: 0,
  appointment: 0,
};

/**
 * Repeats count, but far less than the first note.
 *
 * Two people both finding the line busy is better evidence than one, and three
 * mailbox-full notes are worse than one. Letting every repeat count in full
 * would let a stack of weak notes outweigh a strong one, so extras move the
 * score by this much, twice at most.
 */
const REPEAT_STEP = 5;
const MAX_REPEATS = 2;

/** A second number is another route to the same person. */
const SECOND_NUMBER_BONUS = 6;

/** Lowest score in each tier, highest tier first. */
const TIER_FLOORS: [PriorityTier, number][] = [
  ["highest", 85],
  ["high", 65],
  ["neutral", 45],
  ["lower", 25],
  ["lowest", 0],
];

export function tierForScore(score: number): PriorityTier {
  for (const [tier, floor] of TIER_FLOORS) {
    if (score >= floor) return tier;
  }
  return "lowest";
}

export type PriorityFactor = {
  label: string;
  /** Signed contribution, so the score can be audited rather than trusted. */
  points: number;
};

export type PriorityExclusion = {
  kind: SignalKind;
  label: string;
  /** The comment as written, so the decision can be checked against the sheet. */
  note: string;
};

export type LeadPriority = {
  /** 0-100, with an untouched lead at NEUTRAL_SCORE. */
  score: number;
  tier: PriorityTier;
  tierLabel: string;
  /** One line on why this lead sits where it does. */
  reason: string;
  factors: PriorityFactor[];
  /**
   * Where the lead stands and which source says so — a call of ours, a team
   * comment, or nothing at all. Never presented as "most recent": the comments
   * carry no usable timing.
   */
  currentOutcome: { label: string; source: "call" | "comment" | "none" };
  attempts: number;
  /** Set when a comment closes the lead out. These never enter the queue. */
  excluded: PriorityExclusion | null;
  /** Every comment read, classified, so an unrecognised note stays visible. */
  signals: CommentSignal[];
};

export type PriorityInput = {
  /** The sheet's own comments column, as imported. */
  notes?: string | null;
  /** Colleague columns, as stored (JSON keyed by initials). */
  coworkerNotes?: string | null;
  /** Outcome of our own most recent finished attempt, if there is one. */
  lastOutcome?: string | null;
  attemptCount?: number | null;
  phoneSecondary?: string | null;
};

/**
 * Our own dispositions, in the sheet's vocabulary.
 *
 * A busy signal we recorded is the same evidence as a colleague writing
 * "BUSY", and our no-answer is what "RINGS THRU" describes — the line rang and
 * nobody picked up. Putting them on one scale is what lets a lead with call
 * history and a lead with sheet notes be ranked against each other at all.
 *
 * The outcomes that end a lead are absent on purpose: those take it out of the
 * queue through its status, long before anything here runs.
 */
const OUTCOME_SIGNALS: Partial<Record<Outcome, SignalKind>> = {
  busy: "busy",
  no_answer: "rings_thru",
  voicemail: "voicemail_left",
  other: "unknown",
};

/** Ranked kinds, strongest first — the order reasons and tie-breaks read in. */
const BY_STRENGTH: SignalKind[] = [
  "busy",
  "rings_thru",
  "voicemail_left",
  "voicemail_full",
  "hung_up",
  "neutral",
  "unknown",
];

const REASONS: Record<SignalKind, string> = {
  busy: "the line was engaged, which is the best sign in this data that someone is there",
  rings_thru: "the number rings through normally, so it is live",
  voicemail_left: "a mailbox answers this number",
  voicemail_full: "a mailbox answers and it is full",
  hung_up: "the call was ended from the other end",
  neutral: "the note says nothing either way",
  unknown: "the note has no known meaning, so it is read as neutral",
  dnc: "someone marked it do not call",
  not_interested: "someone recorded them as not interested",
  bad_number: "the number is recorded as bad",
  not_in_service: "the number is recorded as out of service",
  appointment: "a teammate has already booked them",
};

function countKinds(signals: CommentSignal[]): Map<SignalKind, number> {
  const counts = new Map<SignalKind, number>();
  for (const signal of signals) {
    counts.set(signal.kind, (counts.get(signal.kind) ?? 0) + 1);
  }
  return counts;
}

/** What one kind contributes once repeats are taken into account. */
function contribution(kind: SignalKind, count: number): number {
  const weight = WEIGHTS[kind];
  if (weight === 0) return 0;
  const extras = Math.min(count - 1, MAX_REPEATS);
  const magnitude = Math.abs(weight) + extras * REPEAT_STEP;
  return weight < 0 ? -magnitude : magnitude;
}

/** The note as written where there is one, so the UI quotes the sheet. */
function quoteNote(signals: CommentSignal[], kind: SignalKind): string {
  const found = signals.find((signal) => signal.kind === kind);
  return found ? `"${found.raw}"` : SIGNAL_LABELS[kind];
}

function currentOutcomeFor(
  outcome: Outcome | null,
  signals: CommentSignal[],
): LeadPriority["currentOutcome"] {
  // Our own disposition is the one thing here with a known place in time.
  if (outcome) return { label: outcomeDefinition(outcome).label, source: "call" };

  const strongest = BY_STRENGTH.find((kind) => signals.some((signal) => signal.kind === kind));
  if (strongest) return { label: SIGNAL_LABELS[strongest], source: "comment" };

  return { label: "Never attempted", source: "none" };
}

function buildReason(
  signals: CommentSignal[],
  counts: Map<SignalKind, number>,
  attempts: number,
): string {
  const tail = attempts > 0 ? ` ${attempts} attempt${attempts === 1 ? "" : "s"} so far.` : "";

  // Kinds that actually moved the number. A pile of "x" and unknown notes is
  // not a reason for anything.
  const informative = BY_STRENGTH.filter((kind) => counts.get(kind) && WEIGHTS[kind] !== 0);

  if (informative.length === 0) {
    if (signals.length === 0) {
      return `Never attempted and no team notes — ranked on potential.${tail}`;
    }

    // Quoted rather than summarised. A note that moved nothing is still the
    // note somebody wrote, and "no usable signal" told the reader nothing
    // about what it actually said.
    const quoted = signals
      .slice(0, 2)
      .map((signal) => `"${signal.raw}"`)
      .join(", ");
    const more = signals.length > 2 ? ` and ${signals.length - 2} more` : "";

    return `Nothing in the notes (${quoted}${more}) points either way, so it ranks with the untouched leads.${tail}`;
  }

  const strongest = informative[0];
  const head = `${REASONS[strongest]} (${quoteNote(signals, strongest)})`;
  const rest = informative.slice(1);

  if (rest.length === 0) {
    return `Ranked on the notes: ${head}.${tail}`;
  }

  const weighing = rest.map((kind) => quoteNote(signals, kind)).join(", ");
  return `Ranked on the notes: ${head}, weighed against ${weighing}.${tail}`;
}

/**
 * Everything a lead's comments and call history say, before any of it is
 * turned into a number or a sentence. Shared by both entry points below so
 * they cannot read the same lead differently.
 */
function weigh(input: PriorityInput) {
  const coworker = Object.values(parseCoworkerNotes(input.coworkerNotes));
  const signals = classifyComments([input.notes, ...coworker]);

  /**
   * One closing comment is enough.
   *
   * Whoever wrote it knew something this app does not, and a "BUSY" from
   * somebody who had not seen it does not reopen the lead.
   */
  const closing = signals.find((signal) => isExcludingKind(signal.kind)) ?? null;

  // Our own history, in the same vocabulary, so both can be weighed together.
  const outcome = isOutcome(input.lastOutcome) ? input.lastOutcome : null;
  const outcomeKind = outcome ? OUTCOME_SIGNALS[outcome] : undefined;
  const weighed: CommentSignal[] =
    outcome && outcomeKind
      ? [...signals, { kind: outcomeKind, raw: outcomeDefinition(outcome).label }]
      : signals;

  return { signals, closing, outcome, weighed, counts: countKinds(weighed) };
}

function scoreFrom(counts: Map<SignalKind, number>, input: PriorityInput): number {
  let score = NEUTRAL_SCORE;
  for (const [kind, count] of counts) score += contribution(kind, count);
  if (input.phoneSecondary) score += SECOND_NUMBER_BONUS;
  return Math.max(0, Math.min(100, Math.round(score)));
}

/**
 * Score and exclusion only — what the queue needs to put leads in order.
 *
 * The dialer re-reads every callable lead once a second while a call is up, so
 * the ordering path does not build reasons and score breakdowns nobody is
 * looking at. {@link scoreLead} adds those, for the lead on screen and the
 * dozen in the preview. Both run the same arithmetic over the same reading of
 * the comments, so the number the UI explains is the number that ordered the
 * queue.
 */
export function rankLead(input: PriorityInput): {
  score: number;
  excluded: PriorityExclusion | null;
} {
  const { closing, counts } = weigh(input);

  if (closing) {
    return {
      score: 0,
      excluded: { kind: closing.kind, label: SIGNAL_LABELS[closing.kind], note: closing.raw },
    };
  }

  return { score: scoreFrom(counts, input), excluded: null };
}

export function scoreLead(input: PriorityInput): LeadPriority {
  const { signals, closing, outcome, weighed, counts } = weigh(input);
  const attempts = input.attemptCount ?? 0;

  if (closing) {
    return {
      score: 0,
      tier: "excluded",
      tierLabel: PRIORITY_TIER_LABELS.excluded,
      reason: `Held out of the queue: ${REASONS[closing.kind]} (${quoteNote(signals, closing.kind)}).`,
      factors: [],
      currentOutcome: { label: SIGNAL_LABELS[closing.kind], source: "comment" },
      attempts,
      excluded: { kind: closing.kind, label: SIGNAL_LABELS[closing.kind], note: closing.raw },
      signals,
    };
  }

  // The same arithmetic as `rankLead`, itemised. The factors are expected to
  // add up to the score, which is pinned by a test rather than by hope.
  const factors: PriorityFactor[] = [
    { label: "Starting point (untouched lead)", points: NEUTRAL_SCORE },
  ];

  for (const kind of BY_STRENGTH) {
    const count = counts.get(kind);
    if (!count) continue;
    factors.push({
      label: `${SIGNAL_LABELS[kind]}${count > 1 ? ` x${count}` : ""}`,
      points: contribution(kind, count),
    });
  }

  if (input.phoneSecondary) {
    factors.push({ label: "Alternate number to try", points: SECOND_NUMBER_BONUS });
  }

  const score = scoreFrom(counts, input);
  const tier = tierForScore(score);

  return {
    score,
    tier,
    tierLabel: PRIORITY_TIER_LABELS[tier],
    reason: buildReason(weighed, counts, attempts),
    factors,
    currentOutcome: currentOutcomeFor(outcome, weighed),
    attempts,
    excluded: null,
    signals,
  };
}
