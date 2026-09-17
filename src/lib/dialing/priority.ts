import { parseCoworkerNotes } from "@/lib/imports/coworkers";
import {
  classifyComments,
  isExcludingKind,
  SIGNAL_LABELS,
  type CommentSignal,
  type SignalKind,
} from "./comments";
import {
  DEFAULT_PICKUP_MODEL,
  estimateState,
  kindsForState,
  MIN_DIALS,
  PRIORITY_TIER_LABELS,
  STATE_LABELS,
  stateForKinds,
  tierForRate,
  type ExplorationPick,
  type PickupModel,
  type PickupState,
  type PriorityTier,
  type StateEstimate,
  type Tally,
} from "./model";
import { isOutcome, outcomeDefinition, type Outcome } from "./outcomes";

export { PRIORITY_TIER_LABELS, type PriorityTier } from "./model";

/**
 * How likely the next call to a lead is to be picked up, and why.
 *
 * The estimate itself lives in ./model.ts. This file reads a lead — the
 * team's comments and this app's last outcome — decides which state it is
 * in, and says so in words a caller can check against the sheet.
 *
 * Two things this deliberately does not do:
 *
 *   - It never reads a date or an hour. Nothing about timing is known well
 *     enough to use, so a lead's comments are weighed as a set.
 *   - It never ranks across attempt passes. The queue still works every first
 *     attempt before any second (see ./engine.ts); the estimate orders leads
 *     within a pass.
 */

export type PriorityFactor = {
  label: string;
  /** Percentage points, so the breakdown adds up to `score`. */
  points: number;
};

export type PriorityExclusion = {
  kind: SignalKind;
  label: string;
  /** The comment as written, so the decision can be checked against the sheet. */
  note: string;
};

export type LeadPriority = {
  /** Estimated chance the next call is picked up, in percent to one decimal. */
  score: number;
  tier: PriorityTier;
  tierLabel: string;
  /** Why this lead sits where it does, with the counts behind it. */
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
  /** The group of leads the estimate comes from. */
  state: PickupState;
  /** The counts behind `score`; null for an excluded lead. */
  estimate: StateEstimate | null;
  /** Set when the queue picked this lead to learn about its group. */
  exploration?: ExplorationPick;
};

export type PriorityInput = {
  /** The sheet's own comments column, as imported. */
  notes?: string | null;
  /** Colleague columns, as stored (JSON keyed by initials). */
  coworkerNotes?: string | null;
  /** Outcome of our own most recent finished attempt, if there is one. */
  lastOutcome?: string | null;
  attemptCount?: number | null;
};

/**
 * Our own dispositions, in the sheet's vocabulary.
 *
 * A busy we recorded is the same observation as a colleague writing "BUSY",
 * and our no-answer is their "na". The outcomes that end a lead are absent on
 * purpose: those take it out of the queue through its status.
 */
const OUTCOME_SIGNALS: Partial<Record<Outcome, SignalKind>> = {
  busy: "busy",
  no_answer: "no_answer",
  voicemail: "voicemail_left",
  other: "unknown",
};

/** Kinds in the order `currentOutcome` reports them, most telling first. */
const BY_STRENGTH: SignalKind[] = [
  "busy",
  "voicemail_left",
  "voicemail_full",
  "no_answer",
  "rings_thru",
  "hung_up",
  "neutral",
  "unknown",
];

const REASONS: Record<SignalKind, string> = {
  busy: "the line was busy",
  rings_thru: "it rang through with no answer",
  no_answer: "it rang out with no answer",
  neutral: "the note says nothing about the line",
  voicemail_left: "a mailbox answered",
  voicemail_full: "a mailbox answered and it was full",
  hung_up: "the call was ended from the other end",
  unknown: "the note has no known meaning",
  dnc: "someone marked it do not call",
  not_interested: "someone recorded them as not interested",
  bad_number: "the number is recorded as bad",
  not_in_service: "the number is recorded as out of service",
  deceased: "a teammate recorded the contact as deceased",
  appointment: "a teammate has already booked them",
};

/** What happened, per state, for the sentence that explains the estimate. */
const AFTER: Record<Exclude<PickupState, "fresh">, string> = {
  busy: "after a busy",
  voicemail: "after a voicemail",
  no_answer: "after a no-answer",
  hung_up: "after a hang-up",
};

/** Each group of leads, as a sentence names it. */
const GROUPS: Record<PickupState, string> = {
  busy: "leads with an earlier busy",
  voicemail: "leads with an earlier voicemail",
  no_answer: "leads with an earlier no-answer",
  hung_up: "leads with an earlier hang-up",
  fresh: "leads with no earlier result",
};

/** The note as written where there is one, so the UI quotes the sheet. */
function quoteNote(signals: CommentSignal[], kind: SignalKind): string {
  const found = signals.find((signal) => signal.kind === kind);
  return found ? `"${found.raw}"` : SIGNAL_LABELS[kind];
}

/** Every distinct note as written, quoted, in the order they were read. */
function quoteAll(signals: CommentSignal[]): string {
  return [...new Set(signals.map((signal) => signal.raw))].map((raw) => `"${raw}"`).join(", ");
}

function unrecognisedIn(signals: CommentSignal[]): CommentSignal[] {
  return signals.filter((signal) => signal.kind === "unknown");
}

/**
 * The comments nobody could read, by their text, as a sentence of their own.
 *
 * A note this app does not understand never moves the estimate, which is
 * exactly why it has to be spelled out: otherwise a reason built from the
 * notes it *did* understand would read as if those were all there was.
 */
function unrecognisedAside(comments: CommentSignal[]): string {
  const unread = unrecognisedIn(comments);
  return unread.length > 0 ? ` Not recognised: ${quoteAll(unread)}.` : "";
}

function currentOutcomeFor(
  outcome: Outcome | null,
  signals: CommentSignal[],
): LeadPriority["currentOutcome"] {
  // Our own disposition is the one thing here with a known place in time.
  if (outcome) return { label: outcomeDefinition(outcome).label, source: "call" };

  const strongest = BY_STRENGTH.find((kind) => signals.some((signal) => signal.kind === kind));
  const unread = unrecognisedIn(signals);

  // Nothing recognised says anything, so the unread note itself is the only
  // honest answer. "No signal" beside a "mailer", or a label saying a note
  // could not be read, would hide the one thing on the lead worth reading.
  if ((strongest === "neutral" || strongest === "unknown") && unread.length > 0) {
    return { label: quoteAll(unread), source: "comment" };
  }
  if (strongest) return { label: SIGNAL_LABELS[strongest], source: "comment" };

  return { label: "Never attempted", source: "none" };
}

function percent(rate: number): number {
  return Math.round(rate * 1000) / 10;
}

function tally({ pickups, dials }: Tally): string {
  return `${pickups.toLocaleString("en-US")} of ${dials.toLocaleString("en-US")}`;
}

/** "team sheet 27 of 154, your calls 3 of 20" — only the sources that have calls. */
function sources(estimate: StateEstimate): string {
  const parts: string[] = [];
  if (estimate.team.dials > 0) parts.push(`team sheet ${tally(estimate.team)}`);
  if (estimate.own.dials > 0) parts.push(`your calls ${tally(estimate.own)}`);
  return parts.length > 0 ? parts.join(", ") : "no calls yet";
}

/**
 * Everything a lead's comments and our last outcome say, before any of it is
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

  // Our own last outcome, in the same vocabulary, so both are read together.
  const outcome = isOutcome(input.lastOutcome) ? input.lastOutcome : null;
  const outcomeKind = outcome ? OUTCOME_SIGNALS[outcome] : undefined;
  const ours: CommentSignal | null =
    outcome && outcomeKind ? { kind: outcomeKind, raw: outcomeDefinition(outcome).label } : null;
  const weighed = ours ? [...signals, ours] : signals;

  return { signals, closing, outcome, ours, weighed, state: stateForKinds(weighed.map((s) => s.kind)) };
}

/**
 * Estimate and exclusion only — what the queue needs to put leads in order.
 *
 * The dialer re-reads every callable lead once a second while a call is up, so
 * the ordering path builds no sentences. {@link scoreLead} adds those, from
 * the same reading of the lead and the same model, so the number the UI
 * explains is the number that ordered the queue.
 */
export function rankLead(
  input: PriorityInput,
  model: PickupModel = DEFAULT_PICKUP_MODEL,
): {
  /** The rate the queue orders on (0-1). */
  rate: number;
  score: number;
  state: PickupState;
  excluded: PriorityExclusion | null;
} {
  const { closing, state } = weigh(input);

  if (closing) {
    return {
      rate: 0,
      score: 0,
      state,
      excluded: { kind: closing.kind, label: SIGNAL_LABELS[closing.kind], note: closing.raw },
    };
  }

  const rate = estimateState(model, state).rankRate;
  return { rate, score: percent(rate), state, excluded: null };
}

/**
 * The team's other recognised notes, by their text.
 *
 * Only one note decides the state, but the rest were still written, and a
 * reason that quoted only the deciding one would read as if it were all there
 * was.
 */
function alsoNoted(state: PickupState, signals: CommentSignal[]): string {
  const deciding = signals.find((signal) => kindsForState(state).includes(signal.kind))?.raw;
  const others = signals.filter((signal) => signal.kind !== "unknown" && signal.raw !== deciding);
  return others.length > 0 ? ` Also noted: ${quoteAll(others)}.` : "";
}

function evidenceSentence(
  state: PickupState,
  estimate: StateEstimate,
  weighed: CommentSignal[],
  ours: CommentSignal | null,
): string {
  const overall = `${percent(estimate.base)}% overall`;

  if (state === "fresh") {
    return `ranks as a first call: those were picked up about ${percent(estimate.rankRate)}% of the time (${sources(estimate)}), against ${overall}.`;
  }

  const evidence = weighed.find((signal) => kindsForState(state).includes(signal.kind))!;
  const where = evidence === ours ? "on your last call" : `in the notes (${quoteNote(weighed, evidence.kind)})`;
  const what = `${REASONS[evidence.kind][0].toUpperCase()}${REASONS[evidence.kind].slice(1)} ${where}.`;

  if (!estimate.credible) {
    return (
      `${what} Only ${estimate.combined.dials} later call${estimate.combined.dials === 1 ? " is" : "s are"} on record ${AFTER[state]} ` +
      `(${sources(estimate)}) — too few to rank on (${MIN_DIALS} needed) — so it ranks at the overall ${percent(estimate.base)}%.`
    );
  }

  return (
    `${what} Calls ${AFTER[state]} were picked up about ${percent(estimate.smoothed)}% of the time ` +
    `(${sources(estimate)}), against ${overall}.`
  );
}

export function scoreLead(input: PriorityInput, model: PickupModel = DEFAULT_PICKUP_MODEL): LeadPriority {
  const { signals, closing, outcome, ours, weighed, state } = weigh(input);
  const attempts = input.attemptCount ?? 0;
  const tail = attempts > 0 ? ` ${attempts} attempt${attempts === 1 ? "" : "s"} so far.` : "";

  if (closing) {
    return {
      score: 0,
      tier: "excluded",
      tierLabel: PRIORITY_TIER_LABELS.excluded,
      reason: `Held out of the queue: ${REASONS[closing.kind]} (${quoteNote(signals, closing.kind)}).${unrecognisedAside(signals)}`,
      factors: [],
      currentOutcome: { label: SIGNAL_LABELS[closing.kind], source: "comment" },
      attempts,
      excluded: { kind: closing.kind, label: SIGNAL_LABELS[closing.kind], note: closing.raw },
      signals,
      state,
      estimate: null,
    };
  }

  const estimate = estimateState(model, state);
  const score = percent(estimate.rankRate);
  const basePoints = percent(estimate.base);

  let reason: string;
  if (state === "fresh") {
    const sentence = evidenceSentence(state, estimate, weighed, ours);
    if (signals.length > 0) {
      // Every note quoted, by its text. A note that moved nothing is still the
      // note somebody wrote, and the ones this app could not read are the ones
      // a person most needs to see.
      reason = `Nothing in the notes (${quoteAll(signals)}) is a call result, so it ${sentence}`;
    } else if (ours) {
      reason = `Your last call was logged as ${ours.raw}, which is not a call result, so it ${sentence}`;
    } else if (attempts > 0) {
      reason = `No call result recorded yet and no team notes, so it ${sentence}`;
    } else {
      reason = `Never attempted and no team notes, so it ${sentence}`;
    }
  } else {
    reason = `${evidenceSentence(state, estimate, weighed, ours)}${alsoNoted(state, signals)}${unrecognisedAside(signals)}`;
  }

  // The breakdown is the overall rate plus what this lead's group moves it by,
  // so those two lines add up to the score shown. Unrecognised notes are
  // listed by their text at zero, so they are visible without moving anything.
  const factors: PriorityFactor[] = [
    { label: `Overall pickup rate (${tally(estimate.overall)} calls)`, points: basePoints },
    {
      label: estimate.credible
        ? `${STATE_LABELS[state]} (${sources(estimate)}, smoothed)`
        : `${STATE_LABELS[state]} (${estimate.combined.dials} calls, under ${MIN_DIALS}: not used)`,
      points: Math.round((score - basePoints) * 10) / 10,
    },
  ];
  const unread = unrecognisedIn(signals);
  if (unread.length > 0) factors.push({ label: `Unrecognised: ${quoteAll(unread)}`, points: 0 });

  const tier = tierForRate(estimate.rankRate, estimate.base);

  return {
    score,
    tier,
    tierLabel: PRIORITY_TIER_LABELS[tier],
    reason: `${reason}${tail}`,
    factors,
    currentOutcome: currentOutcomeFor(outcome, weighed),
    attempts,
    excluded: null,
    signals,
    state,
    estimate,
  };
}

/**
 * The same priority, marked as an exploration pick.
 *
 * The estimate is unchanged — exploration decides which lead goes first, not
 * what any lead is worth — so this only says why the lead jumped the order.
 */
export function withExploration(priority: LeadPriority, pick: ExplorationPick, model: PickupModel): LeadPriority {
  const best = estimateState(model, pick.best);
  const share = Math.round(pick.share * 100);
  return {
    ...priority,
    exploration: pick,
    reason:
      `Exploration pick: ${GROUPS[pick.chosen]} have a ${share}% chance of beating ` +
      `${GROUPS[pick.best]} (${percent(best.rankRate)}%), so about ${share} in 100 picks go to them ` +
      `until the numbers settle. ${priority.reason}`,
    factors: [...priority.factors, { label: `Exploration pick (${share}% of picks)`, points: 0 }],
  };
}
