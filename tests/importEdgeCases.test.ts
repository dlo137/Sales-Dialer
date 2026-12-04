import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { leadLists, leads, suppressionList } from "@/db/schema";
import { classifyComments } from "@/lib/dialing/comments";
import { collectCoworkerNotes, isTeamNoteColumn } from "@/lib/imports/coworkers";
import { normalizeCell } from "@/lib/imports/filter";
import { parseFollowUp } from "@/lib/imports/followUp";
import { applyMapping, detectMapping } from "@/lib/imports/mapping";
import { parseCsvText } from "@/lib/imports/spreadsheet";
import { parsePhone, splitPhoneCell } from "@/lib/phone";
import { csvCell } from "@/services/export";
import { commitImport } from "./helpers/commitImport";

/**
 * The boundaries the import test sheets probe: odd phone formats, numbers
 * that must be refused, sheet-wide status columns, follow-up dates, and text
 * that must not turn into a live formula when exported.
 */

beforeEach(() => {
  const db = getDb();
  db.delete(leads).run();
  db.delete(leadLists).run();
  db.delete(suppressionList).run();
});

const kinds = (text: string) => classifyComments([text]).map((signal) => signal.kind);

describe("phone numbers", () => {
  it.each([
    ["+1 910-555-0101", "+19105550101"],
    ["910.555.0105", "+19105550105"],
    ["910 555 0108", "+19105550108"],
    ["910–555–0109", "+19105550109"],
    ["910-555-0110 ext. 22", "+19105550110"],
    ["19105550113", "+19105550113"],
    ['="9105550117"', "+19105550117"],
    ["0019105550175", "+19105550175"],
    ["011 44 20 7946 0958", "+442079460958"],
  ])("reads %s", (input, e164) => {
    expect(parsePhone(input).e164).toBe(e164);
  });

  it.each([
    ["555-0115", "Not a valid"],
    ["910-555-01166", "Not a valid"],
    ["N/A", "Too few"],
    ["910-555-CALL", "Letters"],
    ["000-000-0000", "Not a valid"],
    ["911", "Emergency"],
    ["1-911", "Emergency"],
    ["112", "Emergency"],
    ["9.10555E+09", "scientific"],
  ])("refuses %s", (input, reason) => {
    const result = parsePhone(input);
    expect(result.valid).toBe(false);
    expect(result.reason).toContain(reason);
  });

  it("splits two numbers in one cell, and only then", () => {
    expect(splitPhoneCell("910-555-0111 / 910-555-0112")).toEqual(["910-555-0111", "910-555-0112"]);
    expect(splitPhoneCell("910-555-0111 or 910 555 0112")).toHaveLength(2);
    expect(splitPhoneCell("(910) 555-0111")).toEqual(["(910) 555-0111"]);
    // A slash inside a single number is not a second number.
    expect(splitPhoneCell("910/555-0111")).toEqual(["910/555-0111"]);
  });

  it("moves the second number into the alternate on import", () => {
    const [row] = applyMapping([{ Name: "Kurt Lane", Phone: "910-555-0111 / 910-555-0112" }], {
      Name: "fullName",
      Phone: "phonePrimary",
    });
    expect(row.phonePrimary).toBe("910-555-0111");
    expect(row.phoneSecondary).toBe("910-555-0112");
  });
});

describe("status columns", () => {
  it("treats Status and Disposition columns as team notes", () => {
    for (const header of ["Status", "Disposition", "Call Result", "Last Outcome", "BH"]) {
      expect(isTeamNoteColumn(header)).toBe(true);
    }
    // ("City" reads as initials too, but a mapped column is never a team note.)
    for (const header of ["Notes", "Lead Source", "Test Case", "Phone Number"]) {
      expect(isTeamNoteColumn(header)).toBe(false);
    }
    expect(collectCoworkerNotes({ Status: "booked", Phone: "x" }, new Set(["Phone"]))).toEqual({ STATUS: "booked" });
  });

  it.each([
    ["NA", "no_answer"],
    [" na ", "no_answer"],
    ["N/A", "no_answer"],
    ["NIS", "not_in_service"],
    ["Booked", "appointment"],
    ["BOOKED 12/5 2pm", "appointment"],
    ["appt 12/5 @ 2:30 PM", "appointment"],
  ])("reads %s", (text, kind) => {
    expect(kinds(text)).toEqual([kind]);
  });

  it("reads every attempt in a cell, and DNC written out", () => {
    expect(kinds("na, na, nis")).toEqual(["no_answer", "no_answer", "not_in_service"]);
    expect(kinds("DNC - do not call")).toEqual(["dnc", "dnc"]);
    expect(kinds("Do-Not-Call")).toEqual(["dnc"]);
  });

  it("does not read a booking into text that is not one", () => {
    expect(kinds("not booked")).toEqual(["unknown"]);
    expect(kinds("booked?")).toEqual(["unknown"]);
    expect(kinds("call back tues")).toEqual(["unknown"]);
  });
});

describe("follow-up dates", () => {
  const local = (y: number, m: number, d: number, h = 10, min = 0) =>
    Math.floor(new Date(y, m - 1, d, h, min).getTime() / 1000);

  it("reads the forms sheets use", () => {
    expect(parseFollowUp("2026-12-15 10:30")).toBe(local(2026, 12, 15, 10, 30));
    expect(parseFollowUp("2026-12-15")).toBe(local(2026, 12, 15));
    expect(parseFollowUp("12/15/2026")).toBe(local(2026, 12, 15));
    expect(parseFollowUp("12/15/26 2pm")).toBe(local(2026, 12, 15, 14));
    expect(parseFollowUp("2020-01-01")).toBe(local(2020, 1, 1));
  });

  it("refuses what is not a date", () => {
    for (const text of ["next week", "", "13/45/2026", "2026-02-30", "12/15 25pm"]) {
      expect(parseFollowUp(text)).toBeNull();
    }
  });
});

describe("cities", () => {
  it("compares cities ignoring case and spacing", () => {
    expect(normalizeCell("  WILMINGTON ")).toBe(normalizeCell("wilmington"));
    expect(normalizeCell("New  Bern")).toBe("new bern");
  });

  it("splits a city and state written in one cell", () => {
    const [row] = applyMapping([{ Name: "Cy Dunn", Phone: "9105550132", City: "Wilmington, NC" }], {
      Name: "fullName",
      Phone: "phonePrimary",
      City: "city",
    });
    expect(row.city).toBe("Wilmington");
    expect(row.state).toBe("NC");
  });
});

describe("export", () => {
  it("defuses formulas and leaves phone numbers alone", () => {
    expect(csvCell('=HYPERLINK("http://example.com","click")')).toBe(
      `"'=HYPERLINK(""http://example.com"",""click"")"`,
    );
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("+44 20 7946 0958")).toBe("+44 20 7946 0958");
    expect(csvCell("O'Brien")).toBe("O'Brien");
  });
});

describe("a whole sheet, end to end", () => {
  const CSV = [
    "﻿Full Name,Phone Number,city,ST,Disposition,Follow Up,Comments",
    '"Smith, Jo",910-555-0170,Wilmington,NC,booked,,"has, commas"',
    "No Show,910-555-0171,Havelock,NC,na,12/15/2026,",
    ",910-555-0172,New Bern,NC,,next week,first note",
    "Short Row,910-555-0173",
    ",,,,,,",
    "Totals:,,,,,,",
  ].join("\r\n");

  it("imports what it should and keeps what the sheet said", () => {
    const sheet = parseCsvText(CSV);
    const mapping = detectMapping(sheet.headers, sheet.rows);
    expect(mapping["Follow Up"]).toBe("followUp");

    const result = commitImport({
      newListName: "Edge cases",
      sourceType: "csv",
      duplicateStrategy: "skip",
      rows: applyMapping(sheet.rows, mapping),
    });

    // Four numbers; the "Totals:" footer has none and is left out.
    expect(result.imported).toBe(4);
    expect(result.skipped).toBe(1);

    const saved = getDb().select().from(leads).all();
    const byPhone = new Map(saved.map((lead) => [lead.phonePrimary, lead]));

    expect(JSON.parse(byPhone.get("+19105550170")!.coworkerNotes!)).toEqual({ DISPOSITION: "booked" });
    expect(byPhone.get("+19105550171")!.status).toBe("follow_up");
    expect(byPhone.get("+19105550171")!.followUpAt).not.toBeNull();

    const unnamed = byPhone.get("+19105550172")!;
    expect(unnamed.fullName).toBeNull();
    expect(unnamed.followUpAt).toBeNull();
    expect(unnamed.notes).toBe("first note\nFollow-up: next week");
  });
});
