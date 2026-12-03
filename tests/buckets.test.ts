import { describe, expect, it } from "vitest";
import { bucketForLead, type BucketInput } from "@/lib/dialing/buckets";

const lead = (overrides: Partial<BucketInput> = {}): BucketInput => ({
  status: "new",
  isDnc: false,
  lastOutcome: null,
  followUpAt: null,
  notes: null,
  coworkerNotes: null,
  ...overrides,
});
const team = (notes: Record<string, string>) => JSON.stringify(notes);

describe("which bubble a lead belongs in", () => {
  it("is nowhere until something is known about it", () => {
    expect(bucketForLead(lead())).toBeNull();
  });

  it("reads the team's shorthand from an uploaded sheet", () => {
    expect(bucketForLead(lead({ coworkerNotes: team({ DW: "na" }) }))).toBe("noAnswer");
    expect(bucketForLead(lead({ coworkerNotes: team({ DW: "x" }) }))).toBe("noAnswer");
    expect(bucketForLead(lead({ notes: "VM LEFT" }))).toBe("voicemail");
    expect(bucketForLead(lead({ notes: "booked" }))).toBe("booked");
    expect(bucketForLead(lead({ notes: "ni" }))).toBe("rejects");
    expect(bucketForLead(lead({ notes: "do not call" }))).toBe("dnc");
  });

  it("lets a closing note win over any number of no-answers", () => {
    expect(bucketForLead(lead({ coworkerNotes: team({ DW: "na", AR: "x", JS: "appt" }) }))).toBe("booked");
    expect(bucketForLead(lead({ notes: "na", coworkerNotes: team({ DW: "DNC" }) }))).toBe("dnc");
  });

  it("counts dead numbers in no bubble rather than guessing one", () => {
    expect(bucketForLead(lead({ coworkerNotes: team({ DW: "nis" }) }))).toBeNull();
    expect(bucketForLead(lead({ notes: "na", coworkerNotes: team({ DW: "bad #" }) }))).toBeNull();
    expect(bucketForLead(lead({ status: "wrong_number", lastOutcome: "wrong_number" }))).toBeNull();
  });

  it("trusts this app's last call over the sheet's older comments", () => {
    expect(bucketForLead(lead({ notes: "na", lastOutcome: "voicemail", status: "attempted" }))).toBe("voicemail");
    expect(bucketForLead(lead({ notes: "vm left", lastOutcome: "busy", status: "attempted" }))).toBeNull();
  });

  it("uses this app's closing outcomes too", () => {
    expect(bucketForLead(lead({ status: "sale", lastOutcome: "sale" }))).toBe("booked");
    expect(bucketForLead(lead({ status: "not_interested" }))).toBe("rejects");
    expect(bucketForLead(lead({ isDnc: true }))).toBe("dnc");
    expect(bucketForLead(lead({ status: "follow_up", followUpAt: 1 }))).toBe("followUps");
  });

  it("ignores notes it can't read", () => {
    expect(bucketForLead(lead({ notes: "Margaruite", coworkerNotes: team({ DW: "??" }) }))).toBeNull();
  });
});
