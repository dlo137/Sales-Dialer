import { describe, expect, it } from "vitest";
import {
  buildProfile,
  cellMatches,
  countMatches,
  describeFilter,
  filterRowIndexes,
  modeFor,
  normalizeCell,
  profileColumn,
  VALUE_LIST_LIMIT,
  type RawRow,
  type RowFilter,
} from "@/lib/imports/filter";
import { applyMapping, detectMapping } from "@/lib/imports/mapping";

const sheet: RawRow[] = [
  { Name: "Ann Smith", City: "Raleigh", Phone: "9195550001" },
  { Name: "Bob Jones", City: "  RALEIGH ", Phone: "9195550002" },
  { Name: "Cal Smithers", City: "Durham", Phone: "9195550003" },
  { Name: "Dee Brown", City: "", Phone: "9195550004" },
  { Name: "Eve Smith", City: null, Phone: "9195550005" },
  { Name: "Fay Green", City: "raleigh", Phone: "9195550006" },
];

const values = (column: string, keep: string[]): RowFilter => ({ column, mode: "values", values: keep });
const text = (column: string, op: "contains" | "startsWith" | "equals", t: string): RowFilter => ({
  column,
  mode: "text",
  op,
  text: t,
});

describe("normalization", () => {
  it("trims and lowercases, and treats null and blank as empty", () => {
    expect(normalizeCell("  RALEIGH ")).toBe("raleigh");
    expect(normalizeCell(null)).toBe("");
    expect(normalizeCell(undefined)).toBe("");
    expect(normalizeCell("   ")).toBe("");
    expect(normalizeCell(27601)).toBe("27601");
  });

  it("counts spellings of one value together and shows the commonest spelling", () => {
    const profile = buildProfile(sheet, "City");
    expect(profile.values[0]).toEqual({ key: "raleigh", label: "Raleigh", count: 3 });
    expect(profile.values[1]).toEqual({ key: "durham", label: "Durham", count: 1 });
    expect(profile.distinct).toBe(2);
    expect(profile.emptyCount).toBe(2);
  });

  it("sorts by count, then alphabetically", () => {
    const profile = buildProfile([{ C: "b" }, { C: "a" }, { C: "c" }, { C: "c" }], "C");
    expect(profile.values.map((v) => v.key)).toEqual(["c", "a", "b"]);
  });

  it("remembers a column once counted", () => {
    expect(profileColumn(sheet, "City")).toBe(profileColumn(sheet, "City"));
  });
});

describe("value list mode", () => {
  it("keeps the chosen values whatever their case or spacing", () => {
    expect(filterRowIndexes(sheet, [values("City", ["raleigh"])])).toEqual([0, 1, 5]);
  });

  it("keeps several values", () => {
    expect(filterRowIndexes(sheet, [values("City", ["raleigh", "durham"])])).toEqual([0, 1, 2, 5]);
  });

  it("keeps blank cells, null or empty, through the empty entry", () => {
    expect(filterRowIndexes(sheet, [values("City", [""])])).toEqual([3, 4]);
  });

  it("keeps nothing when nothing is chosen", () => {
    expect(countMatches(sheet, [values("City", [])])).toBe(0);
  });

  it("is used up to the value limit, and text match past it", () => {
    const many = Array.from({ length: VALUE_LIST_LIMIT + 1 }, (_, i) => ({ Name: `Person ${i}` }));
    expect(modeFor(buildProfile(many.slice(0, VALUE_LIST_LIMIT), "Name"))).toBe("values");
    expect(modeFor(buildProfile(many, "Name"))).toBe("text");
  });
});

describe("text match mode", () => {
  it("contains", () => {
    expect(filterRowIndexes(sheet, [text("Name", "contains", "SMITH")])).toEqual([0, 2, 4]);
  });

  it("starts with", () => {
    expect(filterRowIndexes(sheet, [text("Name", "startsWith", " ann")])).toEqual([0]);
    expect(filterRowIndexes(sheet, [text("Name", "startsWith", "smith")])).toEqual([]);
  });

  it("is exactly", () => {
    expect(filterRowIndexes(sheet, [text("City", "equals", "raleigh")])).toEqual([0, 1, 5]);
    expect(filterRowIndexes(sheet, [text("Name", "equals", "ann")])).toEqual([]);
  });

  it("never matches a blank cell", () => {
    expect(cellMatches("", text("City", "contains", "a"))).toBe(false);
    expect(cellMatches(null, text("City", "startsWith", "a"))).toBe(false);
  });

  it("lets every row through until some text is typed", () => {
    expect(countMatches(sheet, [text("Name", "contains", "   ")])).toBe(sheet.length);
  });
});

describe("several filters", () => {
  it("are AND-ed", () => {
    expect(
      filterRowIndexes(sheet, [values("City", ["raleigh"]), text("Name", "contains", "smith")]),
    ).toEqual([0]);
  });

  it("with none, everything passes", () => {
    expect(filterRowIndexes(sheet, [])).toHaveLength(sheet.length);
  });
});

describe("matches the old city filter", () => {
  /** The city filter this replaced: trimmed city of the mapped row, in a picked set. */
  function oldCityFilter(raw: RawRow[], picked: Set<string>): number[] {
    const mapped = applyMapping(raw, detectMapping(Object.keys(raw[0]), raw));
    return mapped.flatMap((row, index) => (picked.has((row.city ?? "").trim()) ? [index] : []));
  }

  const file: RawRow[] = [
    { Name: "A", City: "Orlando", Phone: "4075550001" },
    { Name: "B", City: "Tampa", Phone: "4075550002" },
    { Name: "C", City: "", Phone: "4075550003" },
    { Name: "D", City: "  Orlando ", Phone: "4075550004" },
    { Name: "E", City: "Miami", Phone: "4075550005" },
  ];

  it.each([[["Orlando"]], [["Tampa", ""]], [[""]], [["Orlando", "Tampa", "Miami", ""]]])(
    "picking %j gives the same rows",
    (cities) => {
      const before = oldCityFilter(file, new Set(cities));
      const after = filterRowIndexes(file, [values("City", cities.map((c) => c.toLowerCase()))]);
      expect(after).toEqual(before);
    },
  );
});

describe("summary line", () => {
  it("names two values and counts the rest", () => {
    const profile = buildProfile(sheet, "City");
    expect(describeFilter(values("City", ["raleigh"]), profile)).toBe("City is Raleigh");
    expect(describeFilter(values("City", ["raleigh", "durham", ""]), profile)).toBe("City is Raleigh, Durham +1");
  });

  it("quotes the text of a text match", () => {
    expect(describeFilter(text("Last name", "contains", " smith "))).toBe("Last name contains 'smith'");
    expect(describeFilter(text("Name", "startsWith", "a"))).toBe("Name starts with 'a'");
  });
});
