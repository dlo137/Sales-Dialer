import { describe, expect, it } from "vitest";
import { cityKey, countCities, includedRows } from "@/lib/imports/cities";
import { EMPTY_IMPORT_ROW, type ImportRowInput } from "@/lib/imports/types";
import { addressLines, formatAddress } from "@/lib/format";

const row = (city: string, phone = "4075550001"): ImportRowInput => ({
  ...EMPTY_IMPORT_ROW,
  city,
  phonePrimary: phone,
});

describe("city grouping", () => {
  it("counts cities commonest first", () => {
    const counts = countCities([row("Orlando"), row("Tampa"), row("Orlando"), row("Orlando")]);
    expect(counts).toEqual([
      ["Orlando", 3],
      ["Tampa", 1],
    ]);
  });

  it("breaks count ties alphabetically", () => {
    expect(countCities([row("Tampa"), row("Miami")])).toEqual([
      ["Miami", 1],
      ["Tampa", 1],
    ]);
  });

  it("treats whitespace and casing differences as written", () => {
    // Trimmed, but not case-folded: the chip shows the city as the file spells it.
    const counts = countCities([row("  Orlando  "), row("Orlando")]);
    expect(counts).toEqual([["Orlando", 2]]);
  });

  it("buckets rows with no city under the empty key", () => {
    expect(cityKey(undefined)).toBe("");
    expect(countCities([row(""), row("   "), row("Tampa")])).toEqual([
      ["", 2],
      ["Tampa", 1],
    ]);
  });
});

describe("city selection", () => {
  const rows = [row("Orlando"), row("Tampa"), row(""), row("Orlando")];

  it("imports nothing until a city is picked", () => {
    // Selection is opt-in: an empty set is a real choice of nothing.
    expect(includedRows(rows, new Set())).toHaveLength(0);
  });

  it("keeps only the picked cities", () => {
    const kept = includedRows(rows, new Set(["Orlando"]));
    expect(kept.map((entry) => entry.row.city)).toEqual(["Orlando", "Orlando"]);
  });

  it("can pick the no-city bucket on its own", () => {
    const kept = includedRows(rows, new Set([""]));
    expect(kept.map((entry) => entry.row.city)).toEqual([""]);
  });

  it("keeps everything once every city is picked", () => {
    expect(includedRows(rows, new Set(["Orlando", "Tampa", ""]))).toHaveLength(4);
  });

  it("keeps each row's original index so the preview edits the right row", () => {
    // The preview writes back by index; filtering must not shift them.
    const kept = includedRows(rows, new Set(["Tampa", ""]));
    expect(kept.map((entry) => entry.index)).toEqual([1, 2]);
  });

  it("passes everything through when there is no city choice to make", () => {
    // null means the file has one city or none, so the filter is not in play.
    expect(includedRows(rows, null)).toHaveLength(4);
  });
});

describe("address lines", () => {
  it("puts the city on its own line under the street", () => {
    expect(
      addressLines({ address: "12 Oak St", city: "Orlando", state: "FL", postalCode: "32801" }),
    ).toEqual(["12 Oak St", "Orlando, FL 32801"]);
  });

  it("gives one line when there is no street", () => {
    expect(addressLines({ city: "Orlando", state: "FL" })).toEqual(["Orlando, FL"]);
  });

  it("gives one line when there is only a street", () => {
    expect(addressLines({ address: "12 Oak St" })).toEqual(["12 Oak St"]);
  });

  it("drops a postcode with no locality onto its own line", () => {
    expect(addressLines({ address: "12 Oak St", postalCode: "32801" })).toEqual([
      "12 Oak St",
      "32801",
    ]);
  });

  it("is empty when there is nothing to show", () => {
    expect(addressLines({})).toEqual([]);
    expect(addressLines({ address: "  ", city: null, postalCode: "" })).toEqual([]);
  });
});

describe("address formatting", () => {
  it("joins street and locality", () => {
    expect(
      formatAddress({ address: "12 Oak St", city: "Orlando", state: "FL", postalCode: "32801" }),
    ).toBe("12 Oak St · Orlando, FL 32801");
  });

  it("skips whatever is missing", () => {
    expect(formatAddress({ city: "Orlando", state: "FL" })).toBe("Orlando, FL");
    expect(formatAddress({ address: "12 Oak St" })).toBe("12 Oak St");
    expect(formatAddress({ city: "Orlando" })).toBe("Orlando");
  });

  it("is empty when there is nothing to show", () => {
    expect(formatAddress({})).toBe("");
    expect(formatAddress({ address: "  ", city: null, state: null, postalCode: "" })).toBe("");
  });
});
