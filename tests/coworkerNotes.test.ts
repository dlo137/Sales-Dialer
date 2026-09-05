import { describe, expect, it } from "vitest";
import {
  collectCoworkerNotes,
  coworkerColor,
  looksLikeInitials,
  parseCoworkerNotes,
} from "@/lib/imports/coworkers";
import { applyMapping, detectMapping } from "@/lib/imports/mapping";

/**
 * Colleagues' columns on a shared call sheet.
 *
 * Headed by initials, holding their own shorthand. They map to no lead field,
 * so they used to be dropped on import along with the only record of who had
 * already worked the lead.
 */

describe("recognising an initials column", () => {
  it("accepts two to four letters", () => {
    for (const header of ["DW", "AR", "CW", "JMK"]) {
      expect(looksLikeInitials(header)).toBe(true);
    }
  });

  it("rejects anything else", () => {
    for (const header of ["", "A", "Phone Number", "Column 4", "D W", "D1", "Notes2"]) {
      expect(looksLikeInitials(header)).toBe(false);
    }
  });
});

describe("collecting notes from a row", () => {
  const row = { Name: "Ana", Phone: "4075550001", DW: "na", AR: "nis", CW: "  " };

  it("keeps the shorthand exactly as written", () => {
    // "na" is theirs to mean; translating it would invent a record.
    expect(collectCoworkerNotes(row, new Set(["Name", "Phone"]))).toEqual({
      DW: "na",
      AR: "nis",
    });
  });

  it("skips a colleague who left the cell blank", () => {
    expect(collectCoworkerNotes(row, new Set(["Name", "Phone"]))).not.toHaveProperty("CW");
  });

  it("never takes a column the mapping already claimed", () => {
    // A real field whose header happens to be short stays a field.
    const claimed = new Set(["Name", "Phone", "DW"]);
    expect(collectCoworkerNotes(row, claimed)).toEqual({ AR: "nis" });
  });

  it("normalises initials to upper case so one person is one column", () => {
    expect(collectCoworkerNotes({ dw: "bn" }, new Set())).toEqual({ DW: "bn" });
  });
});

describe("through the import mapping", () => {
  it("keeps colleague columns that no lead field wanted", () => {
    const headers = ["Name", "Phone", "DW", "AR"];
    const rows = [{ Name: "Ana", Phone: "4075550001", DW: "na", AR: "bn" }];

    const mapping = detectMapping(headers, rows);
    const [mapped] = applyMapping(rows, mapping);

    expect(mapped.fullName).toBe("Ana");
    expect(mapped.coworkerNotes).toEqual({ DW: "na", AR: "bn" });
  });

  it("leaves the field off entirely when nobody wrote anything", () => {
    const headers = ["Name", "Phone"];
    const rows = [{ Name: "Ana", Phone: "4075550001" }];
    const [mapped] = applyMapping(rows, detectMapping(headers, rows));

    expect(mapped.coworkerNotes).toBeUndefined();
  });
});

describe("reading them back", () => {
  it("round-trips what was stored", () => {
    expect(parseCoworkerNotes(JSON.stringify({ DW: "na", AR: "nis" }))).toEqual({
      DW: "na",
      AR: "nis",
    });
  });

  it("survives anything unreadable rather than breaking the lead", () => {
    expect(parseCoworkerNotes(null)).toEqual({});
    expect(parseCoworkerNotes("")).toEqual({});
    expect(parseCoworkerNotes("not json")).toEqual({});
    expect(parseCoworkerNotes("[1,2]")).toEqual({});
    expect(parseCoworkerNotes(JSON.stringify({ DW: 3, AR: "ok" }))).toEqual({ AR: "ok" });
  });
});

describe("colour coding", () => {
  const palette = ["a", "b", "c", "d", "e"];

  it("gives the same person the same colour every time", () => {
    expect(coworkerColor("DW", palette)).toBe(coworkerColor("DW", palette));
  });

  it("separates the initials in the example", () => {
    const used = ["DW", "AR", "CW"].map((who) => coworkerColor(who, palette));
    expect(new Set(used).size).toBeGreaterThan(1);
  });

  it("always returns a colour from the palette", () => {
    for (const who of ["DW", "AR", "CW", "ZZZZ", "JM"]) {
      expect(palette).toContain(coworkerColor(who, palette));
    }
  });
});
