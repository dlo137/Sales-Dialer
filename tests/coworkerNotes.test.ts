import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { callAttempts, leadLists, leads } from "@/db/schema";
import { parseCsvText } from "@/lib/imports/spreadsheet";
import { commitImport } from "./helpers/commitImport";
import { DEFAULT_SETTINGS, updateSettings } from "@/services/settings";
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

describe("surviving the whole import, both paths", () => {
  const NOW = () => Math.floor(Date.now() / 1000);

  /** The user's real sheet shape: a column per colleague, their own shorthand. */
  const CSV =
    "Name,Phone,City,AR,DP,CV,SS,AP,MB,NH,LH,bh,DW\n" +
    "Ana Diaz,4075550001,Orlando,nis,,bad #,,,,,,,na\n" +
    "Bob Lee,4075550002,Tampa,na,fast bz,,na,,,,,nis,na\n" +
    "Cy Ford,4075550003,Orlando,na,rings thru,,na,,,,,,na\n";

  function importCsv(strategy: "skip" | "update", listId?: number) {
    const sheet = parseCsvText(CSV);
    const rows = applyMapping(sheet.rows, detectMapping(sheet.headers, sheet.rows));
    return commitImport({
      listId,
      newListName: listId ? undefined : "Team sheet",
      sourceType: "csv",
      duplicateStrategy: strategy,
      rows,
    });
  }

  beforeEach(() => {
    const db = getDb();
    db.delete(callAttempts).run();
    db.delete(leads).run();
    db.delete(leadLists).run();
    updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2 });
  });

  it("stores each colleague's own shorthand, spaces and symbols intact", () => {
    const result = importCsv("skip");
    const all = getDb().select().from(leads).where(eq(leads.listId, result.listId)).all();

    const ana = all.find((lead) => lead.fullName === "Ana Diaz")!;
    expect(parseCoworkerNotes(ana.coworkerNotes)).toEqual({ AR: "nis", CV: "bad #", DW: "na" });

    const bob = all.find((lead) => lead.fullName === "Bob Lee")!;
    expect(parseCoworkerNotes(bob.coworkerNotes)).toEqual({
      AR: "na",
      DP: "fast bz",
      SS: "na",
      BH: "nis",
      DW: "na",
    });
  });

  it("fills them in when re-importing over leads that predate the feature", () => {
    // The real case: a list imported before colleague columns were kept, then
    // re-imported with "Update existing" to pick them up.
    const first = importCsv("skip");
    getDb().update(leads).set({ coworkerNotes: null }).run();

    importCsv("update", first.listId);

    const ana = getDb().select().from(leads).all().find((l) => l.fullName === "Ana Diaz")!;
    expect(parseCoworkerNotes(ana.coworkerNotes)).toEqual({ AR: "nis", CV: "bad #", DW: "na" });
  });

  it("keeps the leads' own call history through that update", () => {
    const first = importCsv("skip");
    const before = getDb().select().from(leads).all().map((l) => l.id).sort();

    importCsv("update", first.listId);

    const after = getDb().select().from(leads).all().map((l) => l.id).sort();
    // Updated in place rather than duplicated, so attempts stay attached.
    expect(after).toEqual(before);
  });
});
