import type { SignalKind } from "./comments";

/**
 * The chance that the next call to a lead is picked up.
 *
 * Pure: no database, no React. ./history.ts counts the app's own calls and
 * hands them in; ./priority.ts turns an estimate into what the caller sees.
 *
 * The model is deliberately small, because the evidence is. A lead is put in
 * one of a handful of states by what happened on earlier calls, and each state
 * carries a pickup rate estimated from two sources added together:
 *
 *   - the team's shared call sheet (9-16 T65, 2026-09-16), frozen below, and
 *   - this app's own finished calls, counted live.
 *
 * Every rate is smoothed toward the overall rate (a Beta-Binomial prior), so a
 * state seen on a handful of calls cannot look extreme. A state with fewer
 * than {@link MIN_DIALS} calls behind it is not ranked on its own rate at all.
 *
 * Nothing here reads a date or an hour: no timing is used anywhere.
 */

export type PickupState = "busy" | "voicemail" | "no_answer" | "hung_up" | "fresh";

/**
 * Checked in this order; the first that applies is the lead's state.
 *
 * Busy comes first because it is the one earlier result with a clear effect:
 * on the team sheet a call after a busy was picked up once in 74 tries.
 */
export const PICKUP_STATES: readonly PickupState[] = ["busy", "voicemail", "no_answer", "hung_up", "fresh"];

const STATE_KINDS: Record<Exclude<PickupState, "fresh">, readonly SignalKind[]> = {
  busy: ["busy"],
  voicemail: ["voicemail_left", "voicemail_full"],
  // Rings-through is too rare on the sheet to stand alone (about 20 calls),
  // and it describes the same thing: it rang and nobody came.
  no_answer: ["no_answer", "rings_thru"],
  hung_up: ["hung_up"],
};

export const STATE_LABELS: Record<PickupState, string> = {
  busy: "Busy before",
  voicemail: "Voicemail before",
  no_answer: "No answer before",
  hung_up: "Hung up before",
  fresh: "No earlier result",
};

/** The kinds of earlier result that put a lead in `state`. */
export function kindsForState(state: PickupState): readonly SignalKind[] {
  return state === "fresh" ? [] : STATE_KINDS[state];
}

/** A lead's state from the kinds of result it carries. Anything else reads as fresh. */
export function stateForKinds(kinds: Iterable<SignalKind>): PickupState {
  const present = new Set(kinds);
  for (const state of PICKUP_STATES) {
    if (state === "fresh") break;
    if (STATE_KINDS[state].some((kind) => present.has(kind))) return state;
  }
  return "fresh";
}

export type Tally = { pickups: number; dials: number };

/**
 * What the team sheet says, per state.
 *
 * From the 9-16 T65 export: 1,261 worked leads, each coworker result counted as
 * one call, "nis" read as not in service. Picked up means ni, hung up or
 * appt/booked; not picked up means na, x, busy, rings through, voicemail or a
 * dead line. The sheet records no order, so a lead's pickup was placed after
 * its other results and the rest were averaged over every order. Only calls a
 * lead could still have received count — nothing after a closing note.
 */
export const TEAM_SHEET_EVIDENCE: Readonly<Record<PickupState, Tally>> = {
  fresh: { pickups: 116, dials: 1261 },
  no_answer: { pickups: 53, dials: 394 },
  voicemail: { pickups: 27, dials: 154 },
  busy: { pickups: 1, dials: 74 },
  hung_up: { pickups: 1, dials: 1 },
};

/**
 * How many calls' worth of weight the overall rate carries in each estimate.
 *
 * The value that best explains how far the team sheet's states spread (the
 * Beta-Binomial marginal likelihood peaks at 27). The fit is flat from about
 * 10 to 100, and the order of the well-measured states is the same anywhere
 * in that range.
 */
export const PRIOR_STRENGTH = 27;

/**
 * Calls a state needs before the queue ranks on its own rate.
 *
 * Below this it ranks at the overall rate: a state seen once and picked up
 * once must not jump ahead of one measured over hundreds of calls. The same
 * threshold the analysis used before reporting any rate at all.
 */
export const MIN_DIALS = 50;

export type PickupModel = {
  team: Readonly<Record<PickupState, Tally>>;
  own: Readonly<Record<PickupState, Tally>>;
  /** This app's calls counted in `own`. */
  ownCalls: number;
  /**
   * Every call this app has finished, counted or not. Exploration picks run on
   * it, so the choice holds still while a lead is on screen and moves on after
   * each call — including calls to leads the counts leave out.
   */
  clock: number;
};

export function emptyTallies(): Record<PickupState, Tally> {
  return {
    busy: { pickups: 0, dials: 0 },
    voicemail: { pickups: 0, dials: 0 },
    no_answer: { pickups: 0, dials: 0 },
    hung_up: { pickups: 0, dials: 0 },
    fresh: { pickups: 0, dials: 0 },
  };
}

export function buildPickupModel(own: Record<PickupState, Tally> = emptyTallies(), clock = 0): PickupModel {
  const ownCalls = PICKUP_STATES.reduce((sum, state) => sum + own[state].dials, 0);
  return { team: TEAM_SHEET_EVIDENCE, own, ownCalls, clock: Math.max(clock, ownCalls) };
}

/** The model before this app has finished a call. */
export const DEFAULT_PICKUP_MODEL: PickupModel = buildPickupModel();

export type StateEstimate = {
  state: PickupState;
  team: Tally;
  own: Tally;
  combined: Tally;
  /** Every state, both sources. */
  overall: Tally;
  /** Overall pickup rate: `overall` as a rate. */
  base: number;
  /** The smoothed rate: (pickups + m × base) / (calls + m). */
  smoothed: number;
  /** Whether the state has {@link MIN_DIALS} calls behind it. */
  credible: boolean;
  /** What the queue orders on: `smoothed` when credible, otherwise `base`. */
  rankRate: number;
  /** Beta posterior parameters behind `smoothed`. */
  alpha: number;
  beta: number;
};

const estimates = new WeakMap<PickupModel, Map<PickupState, StateEstimate>>();

function overallOf(model: PickupModel): Tally {
  let pickups = 0;
  let dials = 0;
  for (const state of PICKUP_STATES) {
    pickups += model.team[state].pickups + model.own[state].pickups;
    dials += model.team[state].dials + model.own[state].dials;
  }
  return { pickups, dials };
}

/** Everything known about one state. Memoized per model: the queue asks once per lead. */
export function estimateState(model: PickupModel, state: PickupState): StateEstimate {
  let cache = estimates.get(model);
  if (!cache) {
    cache = new Map();
    estimates.set(model, cache);
  }
  const hit = cache.get(state);
  if (hit) return hit;

  const overall = overallOf(model);
  const base = overall.dials > 0 ? overall.pickups / overall.dials : 0;
  const team = model.team[state];
  const own = model.own[state];
  const combined = { pickups: team.pickups + own.pickups, dials: team.dials + own.dials };
  const alpha = combined.pickups + PRIOR_STRENGTH * base;
  const beta = combined.dials - combined.pickups + PRIOR_STRENGTH * (1 - base);
  const smoothed = alpha / (alpha + beta);
  const credible = combined.dials >= MIN_DIALS;

  const estimate: StateEstimate = {
    state,
    team,
    own,
    combined,
    overall,
    base,
    smoothed,
    credible,
    rankRate: credible ? smoothed : base,
    alpha,
    beta,
  };
  cache.set(state, estimate);
  return estimate;
}

/* ------------------------------------------------------------ Exploration -- */

/**
 * Grid for the exploration integral. Fine enough to resolve a state measured
 * over tens of thousands of calls (a spread of a fraction of a point).
 */
const GRID = 8000;

type Curve = { pdf: Float64Array; cdf: Float64Array };

function betaCurve(alpha: number, beta: number): Curve {
  const pdf = new Float64Array(GRID);
  const cdf = new Float64Array(GRID);
  const logs = new Float64Array(GRID);
  let peak = -Infinity;
  for (let i = 0; i < GRID; i += 1) {
    const x = (i + 0.5) / GRID;
    const value = (alpha - 1) * Math.log(x) + (beta - 1) * Math.log(1 - x);
    logs[i] = value;
    if (value > peak) peak = value;
  }
  let total = 0;
  for (let i = 0; i < GRID; i += 1) {
    pdf[i] = Math.exp(logs[i] - peak);
    total += pdf[i];
  }
  let running = 0;
  for (let i = 0; i < GRID; i += 1) {
    pdf[i] /= total;
    running += pdf[i];
    cdf[i] = running;
  }
  return { pdf, cdf };
}

/**
 * Shares depend only on the counts, not on the clock, and a new model is built
 * after every call — so they are remembered by the counts themselves. Bounded,
 * since each call can change the counts.
 */
const shareCache = new Map<string, Partial<Record<PickupState, number>>>();
const SHARE_CACHE_LIMIT = 64;

function countsKey(model: PickupModel): string {
  return PICKUP_STATES.map((state) => {
    const team = model.team[state];
    const own = model.own[state];
    return `${team.pickups}/${team.dials}+${own.pickups}/${own.dials}`;
  }).join(";");
}

/**
 * For each state on offer, the probability that it truly has the best pickup
 * rate, given everything counted so far.
 *
 * This is the share of picks each state is given. It is not a fixed
 * exploration rate: a state the data has settled on gets nearly every pick, a
 * state that might still be better keeps a share in proportion to that chance,
 * and the shares narrow by themselves as calls come in.
 */
export function explorationShares(
  model: PickupModel,
  states: readonly PickupState[],
): Partial<Record<PickupState, number>> {
  const offered = PICKUP_STATES.filter((state) => states.includes(state));
  const key = `${countsKey(model)}|${offered.join(",")}`;
  const hit = shareCache.get(key);
  if (hit) return hit;

  const shares: Partial<Record<PickupState, number>> = {};
  if (offered.length === 1) {
    shares[offered[0]] = 1;
  } else if (offered.length > 1) {
    const curves = offered.map((state) => {
      const { alpha, beta } = estimateState(model, state);
      return betaCurve(alpha, beta);
    });
    let total = 0;
    const raw = offered.map((_, s) => {
      let p = 0;
      for (let i = 0; i < GRID; i += 1) {
        let others = 1;
        for (let t = 0; t < offered.length; t += 1) {
          if (t !== s) others *= curves[t].cdf[i];
        }
        p += curves[s].pdf[i] * others;
      }
      total += p;
      return p;
    });
    offered.forEach((state, s) => {
      shares[state] = total > 0 ? raw[s] / total : 1 / offered.length;
    });
  }

  if (shareCache.size >= SHARE_CACHE_LIMIT) shareCache.clear();
  shareCache.set(key, shares);
  return shares;
}

export type ExplorationPick = {
  /** The state this pick comes from. */
  chosen: PickupState;
  /** The state the queue would pick on rates alone. */
  best: PickupState;
  /** Chance that `chosen` is really the better bet — its share of picks. */
  share: number;
};

/** Golden-ratio step: consecutive picks spread evenly over the shares. */
const STEP = 0.6180339887498949;

/**
 * Which state the next pick comes from.
 *
 * Deterministic: the draw is the fractional part of a golden-ratio sequence
 * indexed by the model's `clock`, so the up-next preview and the lead actually dialed
 * agree, and over many calls each state is picked in proportion to its share.
 *
 * `best` is the state the queue would take on rates alone. Only states that
 * are credible, or that are the best on offer, count as settled; the rest
 * are what exploration is for.
 */
export function explorationPick(model: PickupModel, states: readonly PickupState[]): ExplorationPick | null {
  const offered = PICKUP_STATES.filter((state) => states.includes(state));
  if (offered.length === 0) return null;

  const best = offered.reduce((a, b) => (estimateState(model, b).rankRate > estimateState(model, a).rankRate ? b : a));
  const shares = explorationShares(model, offered);
  const draw = ((model.clock + 1) * STEP) % 1;

  let running = 0;
  let chosen = offered[offered.length - 1];
  for (const state of offered) {
    running += shares[state] ?? 0;
    if (draw < running) {
      chosen = state;
      break;
    }
  }
  return { chosen, best, share: shares[chosen] ?? 0 };
}

/* ------------------------------------------------------------------ Tiers -- */

export type PriorityTier = "highest" | "high" | "neutral" | "lower" | "lowest" | "excluded";

export const PRIORITY_TIER_LABELS: Record<PriorityTier, string> = {
  highest: "Highest",
  high: "High",
  neutral: "Average",
  lower: "Lower",
  lowest: "Lowest",
  excluded: "Excluded",
};

/**
 * A label for a rate, relative to the overall rate.
 *
 * Presentation only — the queue orders on the rate itself. The bands are
 * ratios so they keep their meaning if this caller's overall rate differs
 * from the team's.
 */
export function tierForRate(rate: number, base: number): Exclude<PriorityTier, "excluded"> {
  if (base <= 0) return "neutral";
  const ratio = rate / base;
  if (ratio >= 1.4) return "highest";
  if (ratio >= 1.15) return "high";
  if (ratio >= 0.85) return "neutral";
  if (ratio >= 0.5) return "lower";
  return "lowest";
}
