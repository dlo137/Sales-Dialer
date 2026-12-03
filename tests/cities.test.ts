import { describe, expect, it } from "vitest";
import { addressLines, formatAddress } from "@/lib/format";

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
