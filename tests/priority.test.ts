import { describe, expect, it } from "vitest";
import { classifyComment, commentKey, splitComments } from "@/lib/dialing/comments";
import {
  buildPickupModel,
  emptyTallies,
  PRIOR_STRENGTH,
  TEAM_SHEET_EVIDENCE,
  type PickupState,
} from "@/lib/dialing/model";
import { rankLead, scoreLead, withExploration, type PriorityTier } from "@/lib/dialing/priority";

/**
 * Reading what the team wrote, and turning it into a pickup estimate.
 *
 * The vocabulary comes from a real shared sheet, so it is full of the same
 * comment written five ways. These tests pin what makes the ranking
 * trustworthy: variations of one comment are one comment, a comment nobody
 * can explain is never given a meaning, and every estimate can be traced back
 * to the counts behind it.
 */

/** Score a lead carrying `comment` in the sheet's comments column. */
function fromComment(comment: string | null, extra: Record<string, unknown> = {}) {
  return scoreLead({ notes: comment, ...extra });
}

/** Score a lead carrying one colleague's note. */
function fromCoworker(note: string) {
  return scoreLead({ coworkerNotes: JSON.stringify({ DW: note }) });
}

/** The team-sheet estimate for a state, worked out here independently. */
function sheetRate(state: PickupState): number {
  const all = Object.values(TEAM_SHEET_EVIDENCE);
  const base = all.reduce((s, t) => s + t.pickups, 0) / all.reduce((s, t) => s + t.dials, 0);
  const { pickups, dials } = TEAM_SHEET_EVIDENCE[state];
  return (pickups + PRIOR_STRENGTH * base) / (dials + PRIOR_STRENGTH);
}

const percent = (rate: number) => Math.round(rate * 1000) / 10;

describe("reading one comment", () => {
  it("treats capitalisation, spacing and punctuation as the same comment", () => {
    const variants = ["VM LEFT", "vm left", "Vm-Left", "  vm   left  ", "VM.LEFT"];
    const keys = new Set(variants.map(commentKey));

    expect(keys.size).toBe(1);
    for (const variant of variants) {
      expect(classifyComment(variant)?.kind).toBe("voicemail_left");
    }
  });

  it("reads every spelling of the exclusions the team uses", () => {
    const expected: Record<string, string> = {
      DNC: "dnc",
      dnc: "dnc",
      DoNotCall: "dnc",
      "DO NT CALL": "dnc",
      "DO NOT CALL": "dnc",
      NI: "not_interested",
      ni: "not_interested",
      NotInterested: "not_interested",
      "NT INTERESTED": "not_interested",
      "NT INT": "not_interested",
      "Not Int": "not_interested",
      "NI via AI": "not_interested",
      "bad #": "bad_number",
      "bad number": "bad_number",
      "bad info": "bad_number",
      "wrong number": "bad_number",
      "wrong #": "bad_number",
      "invalid number": "bad_number",
      DISC: "bad_number",
      "NT IN SVC": "not_in_service",
      "not in service": "not_in_service",
      "out of service": "not_in_service",
      // Not in service, as the team confirmed and the 9-16 sheet shows.
      NIS: "not_in_service",
      nis: "not_in_service",
      "NIS*": "not_in_service",
      Deceased: "deceased",
      DECEASED: "deceased",
      appt: "appointment",
      appointment: "appointment",
      booked: "appointment",
    };

    for (const [comment, kind] of Object.entries(expected)) {
      expect(classifyComment(comment)?.kind, comment).toBe(kind);
    }
  });

  it("reads every spelling of the call results", () => {
    const expected: Record<string, string> = {
      BUSY: "busy",
      "FAST BZ": "busy",
      "FAST BUSY": "busy",
      "busy dial": "busy",
      bi: "busy",
      Bi: "busy",
      "Bi #": "busy",
      "BI #": "busy",
      "RINGS THRU": "rings_thru",
      "RINGS THRU NML": "rings_thru",
      // "na" and "x" mean the call rang out, as the team confirmed.
      x: "no_answer",
      NA: "no_answer",
      na: "no_answer",
      "N/A": "no_answer",
      mailer: "neutral",
      "VM LEFT": "voicemail_left",
      LMVM: "voicemail_left",
      "NML-VM NAME": "voicemail_left",
      "VM Wayne NML": "voicemail_left",
      "VM DIF NM": "voicemail_left",
      "VM FULL": "voicemail_full",
      "VM Full NML": "voicemail_full",
      hangup: "hung_up",
      "hang up": "hung_up",
      "hung up": "hung_up",
      hu: "hung_up",
    };

    for (const [comment, kind] of Object.entries(expected)) {
      expect(classifyComment(comment)?.kind, comment).toBe(kind);
    }
  });

  it("never invents a meaning for a comment it does not know", () => {
    // "nn" and "# change" are on real sheets, but nobody has said what they
    // mean yet.
    const unexplained = ["??", "Margaruite", "nn", "# change", "Wayne", "nml", "call back tues", "dk"];
    for (const comment of unexplained) {
      expect(classifyComment(comment)?.kind, comment).toBe("unknown");
    }
  });

  it("splits a cell holding more than one comment", () => {
    expect(splitComments("na, vm full")).toEqual(["na", "vm full"]);
    // A slash lives inside comments ("N/A") more often than between them.
    expect(splitComments("N/A")).toEqual(["N/A"]);
  });
});

describe("what a comment does to the estimate", () => {
  it("puts a lead in the group its notes describe", () => {
    const state = (comment: string | null) => fromComment(comment).state;

    expect(state(null)).toBe("fresh");
    expect(state("BUSY")).toBe("busy");
    expect(state("FAST BZ")).toBe("busy");
    expect(state("Bi #")).toBe("busy");
    expect(state("VM LEFT")).toBe("voicemail");
    expect(state("VM FULL")).toBe("voicemail");
    expect(state("na")).toBe("no_answer");
    expect(state("x")).toBe("no_answer");
    expect(state("RINGS THRU")).toBe("no_answer");
    expect(state("hung up")).toBe("hung_up");
    expect(state("mailer")).toBe("fresh");
    expect(state("Margaruite")).toBe("fresh");
  });

  it("orders the groups the way the team sheet does: busy last", () => {
    // Voicemail 27/154 and no answer 53/394 were picked up more often than a
    // first call (116/1,261); a call after a busy, once in 74.
    const scores = ["VM LEFT", "na", null, "BUSY"].map((comment) => fromComment(comment).score);

    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(new Set(scores).size).toBe(scores.length);
  });

  it("shows the smoothed team-sheet rate as the score", () => {
    expect(fromComment(null).score).toBe(percent(sheetRate("fresh")));
    expect(fromComment("na").score).toBe(percent(sheetRate("no_answer")));
    expect(fromComment("VM LEFT").score).toBe(percent(sheetRate("voicemail")));
    expect(fromComment("BUSY").score).toBe(percent(sheetRate("busy")));
  });

  it("labels the groups against the overall rate", () => {
    const tier = (comment: string | null): PriorityTier => fromComment(comment).tier;

    expect(tier("VM LEFT")).toBe("highest");
    expect(tier("na")).toBe("high");
    expect(tier(null)).toBe("neutral");
    expect(tier("BUSY")).toBe("lowest");
  });

  it("ranks a group seen on too few calls at the overall rate, not on its own", () => {
    // Hung up: one call on the sheet, and it was picked up. A 100% from one
    // call must not outrank a rate measured over hundreds.
    const hungUp = fromComment("hung up");

    expect(hungUp.estimate?.credible).toBe(false);
    expect(hungUp.score).toBe(percent(hungUp.estimate!.base));
    expect(hungUp.score).toBeLessThan(fromComment("na").score);
    expect(hungUp.reason).toMatch(/too few to rank on/);
  });

  it("ranks an unknown comment exactly where an untouched lead sits", () => {
    // No meaning was found, so no meaning is applied.
    expect(fromComment("Margaruite").score).toBe(fromComment(null).score);
    expect(fromComment("??").score).toBe(fromComment(null).score);
  });

  it("excludes a lead any teammate has closed out", () => {
    for (const comment of ["appt", "booked", "DNC", "NT INT", "bad #", "not in service", "nis", "Deceased"]) {
      const priority = fromComment(comment);
      expect(priority.excluded, comment).not.toBeNull();
      expect(priority.tier).toBe("excluded");
    }
  });

  it("quotes the note that excluded the lead, rather than paraphrasing it", () => {
    const priority = fromComment("appt");
    expect(priority.excluded?.note).toBe("appt");
    expect(priority.reason).toContain("appt");
  });

  it("closes out a deceased contact under its own reason, not as a bad number", () => {
    const priority = fromCoworker("Deceased");

    expect(priority.excluded?.kind).toBe("deceased");
    expect(priority.excluded?.label).toBe("Deceased");
    expect(priority.reason).toContain("deceased");
  });

  it("reads a mailer as no phone signal, not as an unrecognised note", () => {
    const priority = fromComment("mailer");

    expect(priority.signals.map((signal) => signal.kind)).toEqual(["neutral"]);
    expect(priority.score).toBe(fromComment(null).score);
  });

  it("reads colleague columns as well as the comments column", () => {
    expect(fromCoworker("BUSY").state).toBe("busy");
    expect(fromCoworker("appt").excluded).not.toBeNull();
  });
});

describe("a lead with more than one note", () => {
  it("lets a busy decide the group whatever else is written", () => {
    expect(fromComment("VM LEFT, BUSY").state).toBe("busy");
    expect(fromComment("na, busy").state).toBe("busy");
  });

  it("takes a voicemail over a no-answer", () => {
    expect(fromComment("na, vm full").state).toBe("voicemail");
  });

  it("does not count repeats: the groups are measured per lead state, not per note", () => {
    expect(fromComment("BUSY, BUSY").score).toBe(fromComment("BUSY").score);
    expect(fromComment("na, na, x").score).toBe(fromComment("na").score);
  });

  it("excludes on one closing note even when another note looks promising", () => {
    // Whoever wrote "appt" knew something a later "VM LEFT" does not undo.
    expect(fromComment("VM LEFT, appt").excluded?.kind).toBe("appointment");
  });

  it("ignores order entirely — the same notes score the same whichever column holds them", () => {
    const one = scoreLead({ notes: "VM LEFT", coworkerNotes: JSON.stringify({ DW: "BUSY" }) });
    const two = scoreLead({ notes: "BUSY", coworkerNotes: JSON.stringify({ DW: "VM LEFT" }) });

    expect(one.score).toBe(two.score);
  });
});

describe("this app's own calls", () => {
  it("reads our last outcome on the same scale as the sheet", () => {
    expect(scoreLead({ lastOutcome: "busy" }).state).toBe("busy");
    expect(scoreLead({ lastOutcome: "no_answer" }).state).toBe("no_answer");
    expect(scoreLead({ lastOutcome: "voicemail" }).state).toBe("voicemail");
    expect(scoreLead({ lastOutcome: "other" }).state).toBe("fresh");
  });

  it("moves the estimate as calls of ours are counted", () => {
    const own = emptyTallies();
    own.fresh = { pickups: 60, dials: 200 };
    const model = buildPickupModel(own);

    const before = scoreLead({});
    const after = scoreLead({}, model);

    expect(after.score).toBeGreaterThan(before.score);
    expect(after.reason).toContain("your calls 60 of 200");
    expect(after.estimate?.combined).toEqual({ pickups: 176, dials: 1461 });
  });

  it("starts ranking a thin group on its own rate once it has enough calls", () => {
    const own = emptyTallies();
    own.hung_up = { pickups: 20, dials: 60 };
    const model = buildPickupModel(own);
    const priority = scoreLead({ notes: "hu" }, model);

    expect(priority.estimate?.credible).toBe(true);
    expect(priority.score).toBeGreaterThan(fromComment("VM LEFT").score);
  });
});

describe("the ordering path and the display path", () => {
  /**
   * The queue orders leads with `rankLead`, which builds no sentences; the UI
   * explains the same lead with `scoreLead`. If the two ever disagreed, the
   * number shown would not be the number that decided the order.
   */
  const cases: Record<string, Parameters<typeof scoreLead>[0]> = {
    untouched: {},
    busy: { notes: "BUSY" },
    mixed: { notes: "BUSY, VM FULL", coworkerNotes: JSON.stringify({ DW: "vm left" }) },
    repeated: { notes: "busy, fast bz, busy dial" },
    noAnswer: { notes: "RINGS THRU" },
    called: { lastOutcome: "voicemail", attemptCount: 1 },
    thin: { notes: "hung up" },
    unknown: { notes: "nn" },
    unknownBesideBusy: { notes: "BUSY, nn", coworkerNotes: JSON.stringify({ AR: "# change" }) },
    unknownBesideOurOther: { notes: "nn", lastOutcome: "other", attemptCount: 1 },
    booked: { notes: "appt" },
  };

  const own = emptyTallies();
  own.voicemail = { pickups: 1, dials: 40 };
  const models = { "team sheet only": undefined, "with our calls": buildPickupModel(own) };

  it("agree on the score and on the exclusion", () => {
    for (const [label, model] of Object.entries(models)) {
      for (const [name, input] of Object.entries(cases)) {
        const full = scoreLead(input, model);
        const quick = rankLead(input, model);

        expect(quick.score, `${label}: ${name}`).toBe(full.score);
        expect(quick.state, `${label}: ${name}`).toBe(full.state);
        expect(quick.excluded, `${label}: ${name}`).toEqual(full.excluded);
      }
    }
  });

  it("keeps the breakdown adding up to the score in every case", () => {
    for (const [name, input] of Object.entries(cases)) {
      const priority = scoreLead(input);
      if (priority.excluded) continue;

      const total = priority.factors.reduce((sum, factor) => sum + factor.points, 0);
      expect(total, name).toBeCloseTo(priority.score, 6);
    }
  });
});

describe("what the caller is shown", () => {
  it("reports our own outcome as ours, and a comment as the team's", () => {
    const called = scoreLead({ lastOutcome: "busy", attemptCount: 1 });
    expect(called.currentOutcome).toEqual({ label: "Busy", source: "call" });
    expect(called.reason).toContain("on your last call");

    const noted = fromComment("BUSY");
    expect(noted.currentOutcome).toEqual({ label: "Busy", source: "comment" });

    expect(fromComment(null).currentOutcome).toEqual({
      label: "Never attempted",
      source: "none",
    });
  });

  it("reports the attempts it was given", () => {
    expect(fromComment(null, { attemptCount: 2 }).attempts).toBe(2);
    expect(fromComment(null).attempts).toBe(0);
  });

  it("explains the estimate with the counts behind it", () => {
    const priority = fromComment("BUSY, VM FULL");

    expect(priority.reason).toContain('"BUSY"');
    expect(priority.reason).toContain("team sheet 1 of 74");
    // The note that did not decide the group is still quoted.
    expect(priority.reason).toContain('Also noted: "VM FULL"');
    expect(priority.factors[0].label).toMatch(/Overall pickup rate/);
  });

  it("keeps an unrecognised note visible instead of swallowing it", () => {
    const priority = fromComment("Margaruite");

    expect(priority.signals.map((signal) => signal.raw)).toEqual(["Margaruite"]);
    // Quoted, not summarised away: a note this app cannot read is the one a
    // person most needs to read for themselves.
    expect(priority.reason).toContain("Margaruite");
    expect(priority.reason).toMatch(/first call/);
  });

  it("quotes the note that put the lead in its group", () => {
    expect(fromComment("na").reason).toContain('"na"');
  });

  it("quotes every note by its text rather than counting the rest", () => {
    const priority = fromComment("na, x, ??, nn, Wayne");

    for (const note of ["na", "x", "??", "nn", "Wayne"]) {
      expect(priority.reason).toContain(`"${note}"`);
    }
    expect(priority.reason).not.toMatch(/\d+ more/);
  });

  it("quotes a repeated note once", () => {
    const priority = scoreLead({ notes: "nn", coworkerNotes: JSON.stringify({ AR: "nn", DW: "nn" }) });

    expect(priority.reason.match(/"nn"/g)).toHaveLength(1);
  });

  it("shows the note itself as the outcome when nothing in it is recognised", () => {
    expect(fromCoworker("nn").currentOutcome).toEqual({ label: '"nn"', source: "comment" });

    const two = scoreLead({ coworkerNotes: JSON.stringify({ AR: "nn", DW: "# change" }) });
    expect(two.currentOutcome.label).toContain('"nn"');
    expect(two.currentOutcome.label).toContain('"# change"');

    // A mailer beside it says nothing about the line, so it does not get to
    // stand in for it.
    const besideMailer = scoreLead({ coworkerNotes: JSON.stringify({ AR: "nn", SS: "mailer" }) });
    expect(besideMailer.currentOutcome).toEqual({ label: '"nn"', source: "comment" });

    // A note that does mean something still leads.
    expect(fromComment("VM LEFT, nn").currentOutcome.label).toBe("Voicemail");
    expect(fromComment("na").currentOutcome.label).toBe("No answer");
  });

  it("names an unrecognised note alongside the notes that ranked the lead", () => {
    const priority = scoreLead({
      notes: "BUSY",
      coworkerNotes: JSON.stringify({ AR: "nn", DW: "# change" }),
    });

    expect(priority.state).toBe("busy");
    expect(priority.reason).toContain('Not recognised: "nn", "# change".');
  });

  it("names an unrecognised note on an excluded lead too", () => {
    const priority = fromComment("DISC, # change");

    expect(priority.excluded?.kind).toBe("bad_number");
    expect(priority.reason).toContain('Not recognised: "# change".');
  });

  it("lists unrecognised notes by text in the breakdown, not as a count", () => {
    const factor = fromComment("nn, Wayne, nn").factors.find((f) => f.label.startsWith("Unrecognised"));

    expect(factor?.label).toBe('Unrecognised: "nn", "Wayne"');
    expect(factor?.points).toBe(0);
  });

  it("never reports our own call outcome as an unrecognised note", () => {
    // "other" is ours, read as unknown; it is not something a teammate wrote.
    const priority = scoreLead({ notes: "BUSY", lastOutcome: "other" });
    expect(priority.reason).not.toContain("Not recognised");
    expect(priority.factors.some((f) => f.label.startsWith("Unrecognised"))).toBe(false);
  });

  it("says when a lead was picked to explore, without changing its estimate", () => {
    const plain = fromComment("na");
    const model = buildPickupModel();
    const explored = withExploration(plain, { chosen: "no_answer", best: "voicemail", share: 0.16 }, model);

    expect(explored.score).toBe(plain.score);
    expect(explored.reason).toMatch(/^Exploration pick: leads with an earlier no-answer have a 16% chance of beating leads with an earlier voicemail/);
    expect(explored.factors.at(-1)).toEqual({ label: "Exploration pick (16% of picks)", points: 0 });
    expect(explored.factors.reduce((sum, f) => sum + f.points, 0)).toBeCloseTo(plain.score, 6);
  });
});
