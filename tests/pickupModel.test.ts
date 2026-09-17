import { describe, expect, it } from "vitest";
import {
  buildPickupModel,
  emptyTallies,
  estimateState,
  explorationPick,
  explorationShares,
  MIN_DIALS,
  PICKUP_STATES,
  PRIOR_STRENGTH,
  stateForKinds,
  TEAM_SHEET_EVIDENCE,
  tierForRate,
  type PickupState,
} from "@/lib/dialing/model";

/**
 * The pickup model on its own: states, smoothing, and how exploration shares
 * out the picks. No database anywhere in this file.
 */

const teamOnly = buildPickupModel();

describe("which state a lead is in", () => {
  it("takes the first state that applies, busy first", () => {
    expect(stateForKinds([])).toBe("fresh");
    expect(stateForKinds(["neutral", "unknown"])).toBe("fresh");
    expect(stateForKinds(["no_answer"])).toBe("no_answer");
    expect(stateForKinds(["rings_thru"])).toBe("no_answer");
    expect(stateForKinds(["no_answer", "voicemail_full"])).toBe("voicemail");
    expect(stateForKinds(["voicemail_left", "busy", "no_answer"])).toBe("busy");
    expect(stateForKinds(["hung_up", "no_answer"])).toBe("no_answer");
    expect(stateForKinds(["hung_up"])).toBe("hung_up");
  });
});

describe("the smoothed estimate", () => {
  it("pulls every state toward the overall rate by PRIOR_STRENGTH calls", () => {
    const all = Object.values(TEAM_SHEET_EVIDENCE);
    const base = all.reduce((s, t) => s + t.pickups, 0) / all.reduce((s, t) => s + t.dials, 0);

    for (const state of PICKUP_STATES) {
      const { pickups, dials } = TEAM_SHEET_EVIDENCE[state];
      const estimate = estimateState(teamOnly, state);

      expect(estimate.base).toBeCloseTo(base, 12);
      expect(estimate.smoothed).toBeCloseTo((pickups + PRIOR_STRENGTH * base) / (dials + PRIOR_STRENGTH), 12);
      // Always between the raw rate and the overall rate.
      const raw = pickups / dials;
      expect(estimate.smoothed).toBeGreaterThanOrEqual(Math.min(raw, base) - 1e-12);
      expect(estimate.smoothed).toBeLessThanOrEqual(Math.max(raw, base) + 1e-12);
    }
  });

  it("gives the team sheet's busy group about 3.8%, well under a first call", () => {
    expect(estimateState(teamOnly, "busy").smoothed).toBeCloseTo(0.0379, 3);
    expect(estimateState(teamOnly, "fresh").smoothed).toBeCloseTo(0.0923, 3);
  });

  it("never lets a two-call 100% group outrank a well-measured one", () => {
    const own = emptyTallies();
    own.hung_up = { pickups: 2, dials: 2 };
    const model = buildPickupModel(own);
    const thin = estimateState(model, "hung_up");

    expect(thin.combined).toEqual({ pickups: 3, dials: 3 });
    expect(thin.credible).toBe(false);
    expect(thin.rankRate).toBe(thin.base);
    expect(thin.rankRate).toBeLessThan(estimateState(model, "no_answer").rankRate);
    expect(thin.rankRate).toBeLessThan(estimateState(model, "voicemail").rankRate);
  });

  it(`ranks a state on its own rate once it has ${MIN_DIALS} calls`, () => {
    const own = emptyTallies();
    own.hung_up = { pickups: 1, dials: MIN_DIALS - 2 };
    const justShort = estimateState(buildPickupModel(own), "hung_up");
    own.hung_up = { pickups: 1, dials: MIN_DIALS - 1 };
    const enough = estimateState(buildPickupModel(own), "hung_up");

    expect(justShort.combined.dials).toBe(MIN_DIALS - 1);
    expect(justShort.credible).toBe(false);
    expect(enough.combined.dials).toBe(MIN_DIALS);
    expect(enough.credible).toBe(true);
    expect(enough.rankRate).toBe(enough.smoothed);
  });

  it("adds our own calls to the team's, state by state", () => {
    const own = emptyTallies();
    own.busy = { pickups: 5, dials: 26 };
    const estimate = estimateState(buildPickupModel(own), "busy");

    expect(estimate.team).toEqual(TEAM_SHEET_EVIDENCE.busy);
    expect(estimate.own).toEqual({ pickups: 5, dials: 26 });
    expect(estimate.combined).toEqual({ pickups: 6, dials: 100 });
    expect(estimate.overall).toEqual({ pickups: 198 + 5, dials: 1884 + 26 });
  });
});

describe("exploration shares", () => {
  const sum = (shares: Partial<Record<PickupState, number>>) =>
    Object.values(shares).reduce((s, v) => s + (v ?? 0), 0);

  it("add up to one, and give a lone state every pick", () => {
    expect(sum(explorationShares(teamOnly, ["fresh", "no_answer", "voicemail", "busy"]))).toBeCloseTo(1, 9);
    expect(explorationShares(teamOnly, ["fresh"])).toEqual({ fresh: 1 });
    expect(explorationShares(teamOnly, [])).toEqual({});
  });

  it("almost never pick a group the data has settled is worse", () => {
    const shares = explorationShares(teamOnly, ["fresh", "busy"]);

    expect(shares.fresh).toBeGreaterThan(0.95);
    expect(shares.busy).toBeLessThan(0.05);
  });

  it("keep a real share for a group that might still be better", () => {
    // Voicemail 27/154 against no answer 53/394: voicemail looks better, but
    // not by enough to stop checking.
    const shares = explorationShares(teamOnly, ["no_answer", "voicemail"]);

    expect(shares.voicemail).toBeGreaterThan(shares.no_answer!);
    expect(shares.no_answer).toBeGreaterThan(0.05);
    expect(shares.no_answer).toBeLessThan(0.4);
  });

  it("give a thin group a large share until it has been tried", () => {
    const shares = explorationShares(teamOnly, ["no_answer", "voicemail", "hung_up"]);
    expect(shares.hung_up).toBeGreaterThan(0.15);
  });

  it("narrow by themselves as calls come in", () => {
    const own = emptyTallies();
    own.voicemail = { pickups: 450, dials: 2500 };
    own.no_answer = { pickups: 300, dials: 2500 };
    const settled = explorationShares(buildPickupModel(own), ["no_answer", "voicemail"]);

    expect(settled.no_answer).toBeLessThan(explorationShares(teamOnly, ["no_answer", "voicemail"]).no_answer!);
    expect(settled.no_answer).toBeLessThan(0.01);
  });
});

describe("the exploration pick", () => {
  it("is the same for the same clock, so the preview and the dial agree", () => {
    const model = buildPickupModel(emptyTallies(), 17);
    const again = buildPickupModel(emptyTallies(), 17);

    expect(explorationPick(model, ["no_answer", "voicemail"])).toEqual(
      explorationPick(again, ["no_answer", "voicemail"]),
    );
  });

  it("names the best state on offer and the share of the chosen one", () => {
    const pick = explorationPick(teamOnly, ["busy", "fresh", "voicemail"])!;
    const shares = explorationShares(teamOnly, ["busy", "fresh", "voicemail"]);

    expect(pick.best).toBe("voicemail");
    expect(pick.share).toBe(shares[pick.chosen]);
  });

  it("over many calls, picks each state in proportion to its share", () => {
    const states: PickupState[] = ["fresh", "no_answer", "voicemail"];
    const shares = explorationShares(teamOnly, states);
    const counts = new Map<PickupState, number>();
    const calls = 2000;

    for (let clock = 0; clock < calls; clock += 1) {
      const pick = explorationPick(buildPickupModel(emptyTallies(), clock), states)!;
      counts.set(pick.chosen, (counts.get(pick.chosen) ?? 0) + 1);
    }

    for (const state of states) {
      // A low-discrepancy sequence: within a point of the share after 2,000 calls.
      expect(Math.abs((counts.get(state) ?? 0) / calls - shares[state]!), state).toBeLessThan(0.01);
    }
  });

  it("returns nothing when nothing is on offer", () => {
    expect(explorationPick(teamOnly, [])).toBeNull();
  });
});

describe("tier labels", () => {
  it("describe a rate relative to the overall rate", () => {
    expect(tierForRate(0.15, 0.1)).toBe("highest");
    expect(tierForRate(0.12, 0.1)).toBe("high");
    expect(tierForRate(0.1, 0.1)).toBe("neutral");
    expect(tierForRate(0.09, 0.1)).toBe("neutral");
    expect(tierForRate(0.06, 0.1)).toBe("lower");
    expect(tierForRate(0.03, 0.1)).toBe("lowest");
    expect(tierForRate(0.03, 0)).toBe("neutral");
  });
});
