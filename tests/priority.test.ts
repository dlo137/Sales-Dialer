import { describe, expect, it } from "vitest";
import { classifyComment, commentKey, splitComments } from "@/lib/dialing/comments";
import { NEUTRAL_SCORE, rankLead, scoreLead, type PriorityTier } from "@/lib/dialing/priority";

/**
 * Ranking leads on what the team wrote about them.
 *
 * The vocabulary comes from a real shared sheet, so it is full of the same
 * comment written five ways. These tests pin the two things that make the
 * ranking trustworthy: that variations of one comment are one comment, and
 * that a comment nobody can explain is never given a meaning.
 */

/** Score a lead carrying `comment` in the sheet's comments column. */
function fromComment(comment: string | null, extra: Record<string, unknown> = {}) {
  return scoreLead({ notes: comment, ...extra });
}

/** Score a lead carrying one colleague's note. */
function fromCoworker(note: string) {
  return scoreLead({ coworkerNotes: JSON.stringify({ DW: note }) });
}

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
      NIS: "not_interested",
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
      appt: "appointment",
      appointment: "appointment",
    };

    for (const [comment, kind] of Object.entries(expected)) {
      expect(classifyComment(comment)?.kind, comment).toBe(kind);
    }
  });

  it("reads every spelling of the ranked outcomes", () => {
    const expected: Record<string, string> = {
      BUSY: "busy",
      "FAST BZ": "busy",
      "FAST BUSY": "busy",
      "busy dial": "busy",
      "RINGS THRU": "rings_thru",
      "RINGS THRU NML": "rings_thru",
      x: "neutral",
      NA: "neutral",
      "N/A": "neutral",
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
    };

    for (const [comment, kind] of Object.entries(expected)) {
      expect(classifyComment(comment)?.kind, comment).toBe(kind);
    }
  });

  it("never invents a meaning for a comment it does not know", () => {
    for (const comment of ["??", "Margaruite", "bi", "Wayne", "nml", "call back tues"]) {
      expect(classifyComment(comment)?.kind, comment).toBe("unknown");
    }
  });

  it("splits a cell holding more than one comment", () => {
    expect(splitComments("na, vm full")).toEqual(["na", "vm full"]);
    // A slash lives inside comments ("N/A") more often than between them.
    expect(splitComments("N/A")).toEqual(["N/A"]);
  });
});

describe("what a comment is worth", () => {
  /** Tier for a lead whose only comment is `comment`. */
  const tier = (comment: string | null): PriorityTier => fromComment(comment).tier;

  it("puts the tiers in the order the team ranked them", () => {
    expect(tier("BUSY")).toBe("highest");
    expect(tier("FAST BZ")).toBe("highest");
    expect(tier("RINGS THRU")).toBe("high");
    expect(tier(null)).toBe("neutral");
    expect(tier("")).toBe("neutral");
    expect(tier("x")).toBe("neutral");
    expect(tier("NA")).toBe("neutral");
    expect(tier("VM LEFT")).toBe("lower");
    expect(tier("LMVM")).toBe("lower");
    expect(tier("VM FULL")).toBe("lowest");
    expect(tier("hung up")).toBe("lowest");
  });

  it("scores strictly down the tiers", () => {
    const scores = ["BUSY", "RINGS THRU", null, "VM LEFT", "VM FULL"].map(
      (comment) => fromComment(comment).score,
    );

    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(new Set(scores).size).toBe(scores.length);
  });

  it("holds an untouched lead at the neutral mark, between the two", () => {
    const fresh = fromComment(null);

    expect(fresh.score).toBe(NEUTRAL_SCORE);
    // The rule that matters: a commented lead is not automatically ahead of an
    // untouched one. Two of these five rank below it.
    expect(fromComment("BUSY").score).toBeGreaterThan(fresh.score);
    expect(fromComment("RINGS THRU").score).toBeGreaterThan(fresh.score);
    expect(fromComment("VM LEFT").score).toBeLessThan(fresh.score);
    expect(fromComment("VM FULL").score).toBeLessThan(fresh.score);
  });

  it("ranks an unknown comment exactly where an untouched lead sits", () => {
    // No meaning was found, so no meaning is applied.
    expect(fromComment("Margaruite").score).toBe(fromComment(null).score);
    expect(fromComment("??").score).toBe(NEUTRAL_SCORE);
  });

  it("excludes a lead any teammate has closed out", () => {
    for (const comment of ["appt", "DNC", "NT INT", "bad #", "not in service"]) {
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

  it("reads colleague columns as well as the comments column", () => {
    expect(fromCoworker("BUSY").tier).toBe("highest");
    expect(fromCoworker("appt").excluded).not.toBeNull();
  });
});

describe("a lead with a history rather than one comment", () => {
  it("lets a weak outcome drag a neutral note down", () => {
    // The team's own example: "na, vm full" is a dead mailbox, not a blank.
    expect(fromComment("na, vm full").tier).toBe("lowest");
    expect(fromComment("na, vm full").score).toBe(fromComment("vm full").score);
  });

  it("weighs a strong signal above a weak one without ignoring the weak one", () => {
    const both = fromComment("BUSY, VM FULL").score;

    expect(both).toBeGreaterThan(fromComment("VM FULL").score);
    expect(both).toBeLessThan(fromComment("BUSY").score);
  });

  it("counts agreement, but far less than the first note", () => {
    const once = fromComment("BUSY").score;
    const twice = fromComment("BUSY, BUSY").score;

    expect(twice).toBeGreaterThan(once);
    // Never enough for a pile of weak notes to outrank a strong one.
    expect(fromComment("RINGS THRU, RINGS THRU, RINGS THRU").score).toBeLessThan(once);
  });

  it("excludes on one closing note even when another note looks promising", () => {
    // Whoever wrote "appt" knew something a later "BUSY" does not undo.
    expect(fromComment("BUSY, appt").excluded?.kind).toBe("appointment");
  });

  it("ignores dates entirely — the same notes score the same whenever they arrived", () => {
    const early = scoreLead({ notes: "VM LEFT", coworkerNotes: JSON.stringify({ DW: "BUSY" }) });
    const late = scoreLead({ notes: "BUSY", coworkerNotes: JSON.stringify({ DW: "VM LEFT" }) });

    // Order of arrival is the only difference, and the notes carry no reliable
    // timing, so it must make none.
    expect(early.score).toBe(late.score);
  });
});

describe("the ordering path and the display path", () => {
  /**
   * The queue orders leads with `rankLead`, which skips building the reasons
   * and the breakdown; the UI explains the same lead with `scoreLead`. If the
   * two ever disagreed, the number shown would not be the number that decided
   * the order.
   */
  const cases: Record<string, Parameters<typeof scoreLead>[0]> = {
    untouched: {},
    busy: { notes: "BUSY" },
    mixed: { notes: "BUSY, VM FULL", coworkerNotes: JSON.stringify({ DW: "vm left" }) },
    repeated: { notes: "busy, fast bz, busy dial" },
    withAlternate: { notes: "RINGS THRU", phoneSecondary: "+14075550111" },
    called: { lastOutcome: "voicemail", attemptCount: 1 },
    unknown: { notes: "bi" },
    booked: { notes: "appt" },
  };

  it("agree on the score and on the exclusion", () => {
    for (const [name, input] of Object.entries(cases)) {
      const full = scoreLead(input);
      const quick = rankLead(input);

      expect(quick.score, name).toBe(full.score);
      expect(quick.excluded, name).toEqual(full.excluded);
    }
  });

  it("keeps the breakdown adding up to the score in every case", () => {
    for (const [name, input] of Object.entries(cases)) {
      const priority = scoreLead(input);
      if (priority.excluded) continue;

      const total = priority.factors.reduce((sum, factor) => sum + factor.points, 0);
      expect(total, name).toBe(priority.score);
    }
  });
});

describe("what the caller is shown", () => {
  it("reports our own outcome as ours, and a comment as the team's", () => {
    const called = scoreLead({ lastOutcome: "busy", attemptCount: 1 });
    expect(called.currentOutcome).toEqual({ label: "Busy", source: "call" });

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

  it("ranks our own call history on the same scale as the sheet", () => {
    // A busy signal we recorded is the same evidence as a colleague writing it.
    expect(scoreLead({ lastOutcome: "busy" }).tier).toBe("highest");
    expect(scoreLead({ lastOutcome: "no_answer" }).tier).toBe("high");
    expect(scoreLead({ lastOutcome: "voicemail" }).tier).toBe("lower");
  });

  it("explains the score, and adds up to it", () => {
    const priority = fromComment("BUSY, VM FULL");
    const total = priority.factors.reduce((sum, factor) => sum + factor.points, 0);

    expect(total).toBe(priority.score);
    expect(priority.reason).toContain("BUSY");
    expect(priority.reason).toContain("VM FULL");
  });

  it("keeps an unrecognised note visible instead of swallowing it", () => {
    const priority = fromComment("Margaruite");

    expect(priority.signals.map((signal) => signal.raw)).toEqual(["Margaruite"]);
    // Quoted, not summarised away: a note this app cannot read is the one a
    // person most needs to read for themselves.
    expect(priority.reason).toContain("Margaruite");
    expect(priority.reason).toMatch(/untouched leads/);
  });

  it("quotes a note that is understood but says nothing", () => {
    // "na" has a known meaning — it just does not point either way — and the
    // reason says which note it is reporting on rather than shrugging.
    expect(fromComment("na").reason).toContain('"na"');
  });

  it("counts the rest rather than listing every note", () => {
    const priority = fromComment("na, x, ??, bi, Wayne");

    expect(priority.reason).toContain('"na"');
    expect(priority.reason).toContain("and 3 more");
  });
});
