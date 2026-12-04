import { beforeEach, describe, expect, it } from "vitest";
import { applyMapping, detectMapping, splitFullName } from "@/lib/imports/mapping";
import type { ImportRowInput } from "@/lib/imports/types";
import { getDb } from "@/db";
import { leadLists, leads, suppressionList } from "@/db/schema";
import { analyzeForList } from "@/services/imports";
import { commitImport } from "./helpers/commitImport";
import { suppressPhone } from "@/services/suppression";

beforeEach(() => {
  const db = getDb();
  db.delete(leads).run();
  db.delete(leadLists).run();
  db.delete(suppressionList).run();
});

function row(overrides: Partial<ImportRowInput> = {}): ImportRowInput {
  return {
    firstName: "",
    lastName: "",
    fullName: "Jane Doe",
    company: "",
    email: "",
    phonePrimary: "(407) 555-1212",
    phoneSecondary: "",
    address: "",
    city: "",
    state: "",
    postalCode: "",
    notes: "",
    ...overrides,
  };
}

describe("column detection", () => {
  it("recognizes the common full-name headers", () => {
    for (const header of ["Name", "Full Name", "Customer Name", "Lead Name", "Contact", "Contact Name"]) {
      expect(detectMapping([header])[header]).toBe("fullName");
    }
  });

  it("recognizes first and last name headers", () => {
    expect(detectMapping(["First Name"])["First Name"]).toBe("firstName");
    expect(detectMapping(["fname"])["fname"]).toBe("firstName");
    expect(detectMapping(["Last Name"])["Last Name"]).toBe("lastName");
    expect(detectMapping(["lname"])["lname"]).toBe("lastName");
  });

  it("recognizes the common phone headers", () => {
    for (const header of ["Phone", "Phone Number", "Telephone", "Mobile", "Cell", "Cell Phone", "Primary Phone", "Contact Number"]) {
      expect(detectMapping([header])[header]).toBe("phonePrimary");
    }
  });

  it("recognizes alternate phone headers", () => {
    for (const header of ["Phone 2", "Phone2", "Alternate Phone", "Secondary Phone", "Other Phone"]) {
      expect(detectMapping([header])[header]).toBe("phoneSecondary");
    }
  });

  it("recognizes company and email headers", () => {
    for (const header of ["Company", "Business", "Organization"]) {
      expect(detectMapping([header])[header]).toBe("company");
    }
    for (const header of ["Email", "Email Address", "E-Mail"]) {
      expect(detectMapping([header])[header]).toBe("email");
    }
  });

  it("is insensitive to case, underscores and punctuation", () => {
    expect(detectMapping(["PHONE_NUMBER"])["PHONE_NUMBER"]).toBe("phonePrimary");
    expect(detectMapping(["e-mail address"])["e-mail address"]).toBe("email");
  });

  it("assigns each field to only one column", () => {
    const mapping = detectMapping(["Phone", "Cell Phone"]);
    const assigned = Object.values(mapping).filter((f) => f === "phonePrimary");
    expect(assigned).toHaveLength(1);
  });

  it("leaves unknown columns unmapped rather than guessing", () => {
    expect(detectMapping(["Lead Score"])["Lead Score"]).toBe("");
  });

  it("maps short headers only by exact alias, never by substring", () => {
    // "ST" appears inside "customer name"; a substring match there would steal
    // the full-name column and leave the real name column unmapped.
    const mapping = detectMapping(["Customer Name", "Business", "Cell Phone", "City", "ST"]);
    expect(mapping["ST"]).toBe("state");
    expect(mapping["Customer Name"]).toBe("fullName");
    expect(mapping["City"]).toBe("city");
  });

  it("maps a realistic messy header row end to end", () => {
    const mapping = detectMapping([
      "Customer Name",
      "Business",
      "Cell Phone",
      "Phone 2",
      "E-Mail Address",
      "City",
      "ST",
      "Notes",
    ]);
    expect(mapping).toEqual({
      "Customer Name": "fullName",
      Business: "company",
      "Cell Phone": "phonePrimary",
      "Phone 2": "phoneSecondary",
      "E-Mail Address": "email",
      City: "city",
      ST: "state",
      Notes: "notes",
    });
  });
});

describe("name splitting", () => {
  it("splits a plain full name", () => {
    expect(splitFullName("John Smith")).toEqual({ firstName: "John", lastName: "Smith" });
  });

  it("handles a comma-separated name", () => {
    expect(splitFullName("Smith, John")).toEqual({ firstName: "John", lastName: "Smith" });
  });

  it("handles multi-word surnames", () => {
    expect(splitFullName("Ana Maria De La Cruz")).toEqual({
      firstName: "Ana",
      lastName: "Maria De La Cruz",
    });
  });

  it("handles a single name", () => {
    expect(splitFullName("Cher")).toEqual({ firstName: "Cher", lastName: "" });
  });
});

describe("applyMapping", () => {
  it("derives a full name from first + last", () => {
    const mapped = applyMapping([{ First: "John", Last: "Smith" }], {
      First: "firstName",
      Last: "lastName",
    });
    expect(mapped[0].fullName).toBe("John Smith");
  });

  it("derives first + last from a full name", () => {
    const mapped = applyMapping([{ Name: "John Smith" }], { Name: "fullName" });
    expect(mapped[0].firstName).toBe("John");
    expect(mapped[0].lastName).toBe("Smith");
  });

  it("ignores columns the user left unmapped", () => {
    const mapped = applyMapping([{ Name: "John", Junk: "ignore me" }], {
      Name: "fullName",
      Junk: "",
    });
    expect(Object.values(mapped[0])).not.toContain("ignore me");
  });
});

describe("import analysis", () => {
  it("normalizes phone numbers on the way in", () => {
    const { rows } = analyzeForList([row({ phonePrimary: "(407) 555-1212" })]);
    expect(rows[0].phoneE164).toBe("+14075551212");
    expect(rows[0].status).toBe("valid");
  });

  it("flags an unusable phone number as invalid instead of dropping it", () => {
    const { rows, summary } = analyzeForList([row({ phonePrimary: "call me" })]);
    expect(rows[0].status).toBe("invalid");
    expect(rows[0].row.fullName).toBe("Jane Doe"); // original data preserved
    expect(summary.invalid).toBe(1);
  });

  it("imports a row with a good number and no name, with a warning", () => {
    const { rows } = analyzeForList([row({ fullName: "", firstName: "", lastName: "" })]);
    expect(rows[0].status).toBe("valid");
    expect(rows[0].message).toMatch(/Unnamed lead/);
  });

  it("detects duplicates within the same file by normalized number", () => {
    const { rows, summary } = analyzeForList([
      row({ phonePrimary: "(407) 555-1212" }),
      // Same number, different formatting — still a duplicate.
      row({ phonePrimary: "407.555.1212" }),
    ]);
    expect(rows[0].status).toBe("valid");
    expect(rows[1].status).toBe("duplicate");
    expect(summary.duplicates).toBe(1);
  });

  it("summarizes every category", () => {
    suppressPhone("+14075550000", "test");
    const { summary } = analyzeForList([
      row({ phonePrimary: "4075551111" }),
      row({ phonePrimary: "4075551111" }),
      row({ phonePrimary: "nope" }),
      row({ phonePrimary: "4075550000" }),
    ]);
    expect(summary).toEqual({ rowsDetected: 4, valid: 1, invalid: 1, duplicates: 1, suppressed: 1 });
  });
});

describe("suppression at import time", () => {
  it("marks a suppressed number and refuses to import it", () => {
    suppressPhone("+14075551212", "Do Not Call");

    const { rows } = analyzeForList([row()]);
    expect(rows[0].status).toBe("suppressed");

    const result = commitImport({
      newListName: "Suppressed Test",
      sourceType: "csv",
      duplicateStrategy: "skip",
      rows: [row()],
    });

    expect(result.imported).toBe(0);
    expect(getDb().select().from(leads).all()).toHaveLength(0);
  });

  it("keeps a DNC number suppressed across a later import, even with 'import anyway'", () => {
    suppressPhone("+14075551212", "Do Not Call");

    const result = commitImport({
      newListName: "Later Import",
      sourceType: "csv",
      duplicateStrategy: "import",
      rows: [row()],
    });

    expect(result.imported).toBe(0);
    expect(result.skipped).toBe(1);
  });
});

describe("duplicate strategies", () => {
  function seedList() {
    return commitImport({
      newListName: "Base",
      sourceType: "csv",
      duplicateStrategy: "skip",
      rows: [row({ fullName: "Jane Doe", company: "Acme" })],
    });
  }

  it("skip is the default and leaves the existing lead alone", () => {
    const base = seedList();
    const again = commitImport({
      listId: base.listId,
      sourceType: "csv",
      duplicateStrategy: "skip",
      rows: [row({ fullName: "Jane Changed", company: "New Co" })],
    });

    expect(again.imported).toBe(0);
    expect(again.skipped).toBe(1);
    const stored = getDb().select().from(leads).all();
    expect(stored).toHaveLength(1);
    expect(stored[0].fullName).toBe("Jane Doe");
  });

  it("import anyway creates a second row", () => {
    const base = seedList();
    const again = commitImport({
      listId: base.listId,
      sourceType: "csv",
      duplicateStrategy: "import",
      rows: [row()],
    });

    expect(again.imported).toBe(1);
    expect(getDb().select().from(leads).all()).toHaveLength(2);
  });

  it("update refreshes the existing lead in place", () => {
    const base = seedList();
    const again = commitImport({
      listId: base.listId,
      sourceType: "csv",
      duplicateStrategy: "update",
      rows: [row({ fullName: "Jane Updated", company: "New Co" })],
    });

    expect(again.updated).toBe(1);
    const stored = getDb().select().from(leads).all();
    expect(stored).toHaveLength(1);
    expect(stored[0].fullName).toBe("Jane Updated");
    expect(stored[0].company).toBe("New Co");
  });
});

describe("commit", () => {
  it("stores E.164 for dialing and keeps the raw text for display", () => {
    commitImport({
      newListName: "Format Test",
      sourceType: "csv",
      duplicateStrategy: "skip",
      rows: [row({ phonePrimary: "(407) 555-1212" })],
    });

    const stored = getDb().select().from(leads).get()!;
    expect(stored.phonePrimary).toBe("+14075551212");
    expect(stored.phonePrimaryRaw).toBe("(407) 555-1212");
  });

  it("creates a new list when no list id is given", () => {
    const result = commitImport({
      newListName: "Brand New",
      sourceType: "xlsx",
      duplicateStrategy: "skip",
      rows: [row()],
    });

    const list = getDb().select().from(leadLists).get()!;
    expect(list.name).toBe("Brand New");
    expect(list.sourceType).toBe("xlsx");
    expect(result.imported).toBe(1);
  });

  it("never writes an invalid row", () => {
    const result = commitImport({
      newListName: "Mixed",
      sourceType: "csv",
      duplicateStrategy: "skip",
      rows: [row({ phonePrimary: "4075551212" }), row({ phonePrimary: "garbage" })],
    });

    expect(result.imported).toBe(1);
    expect(result.skipped).toBe(1);
    expect(getDb().select().from(leads).all()).toHaveLength(1);
  });

  it("imports new leads with zero attempts and 'new' status", () => {
    commitImport({
      newListName: "Fresh",
      sourceType: "csv",
      duplicateStrategy: "skip",
      rows: [row()],
    });

    const stored = getDb().select().from(leads).get()!;
    expect(stored.attemptCount).toBe(0);
    expect(stored.status).toBe("new");
    expect(stored.isDnc).toBe(false);
  });
});

describe("unlabelled city column", () => {
  /** Rows keyed by header, the shape parseCsvText/parseXlsxBytes produce. */
  const build = (headers: string[], records: string[][]) =>
    records.map((values) => Object.fromEntries(headers.map((h, i) => [h, values[i] ?? ""])));

  it("recovers a blank-headed city sitting between address and state", () => {
    // What the export actually looks like: the city header is empty, so
    // normalizeHeaders named it "Column 4".
    const headers = ["Name", "Phone", "Address", "Column 4", "State", "Zip"];
    const rows = build(headers, [
      ["Ana Diaz", "4075550001", "12 Oak St", "Orlando", "FL", "32801"],
      ["Bob Lee", "4075550002", "5 Pine Ave", "Tampa", "FL", "33601"],
      ["Cy Ford", "4075550003", "9 Elm Rd", "Kissimmee", "FL", "34741"],
    ]);

    const mapping = detectMapping(headers, rows);
    expect(mapping["Column 4"]).toBe("city");
    expect(applyMapping(rows, mapping)[0].city).toBe("Orlando");
  });

  it("recovers one sitting immediately before the postcode", () => {
    const headers = ["Name", "Phone", "Address", "Column 4", "Zip"];
    const rows = build(headers, [
      ["Ana", "4075550001", "12 Oak St", "Orlando", "32801"],
      ["Bob", "4075550002", "5 Pine Ave", "Tampa", "33601"],
    ]);
    expect(detectMapping(headers, rows)["Column 4"]).toBe("city");
  });

  it("recovers one sitting just after the postcode", () => {
    const headers = ["Name", "Phone", "Zip", "Column 4"];
    const rows = build(headers, [
      ["Ana", "4075550001", "32801", "Orlando"],
      ["Bob", "4075550002", "33601", "Tampa"],
    ]);
    expect(detectMapping(headers, rows)["Column 4"]).toBe("city");
  });

  it("does not mistake a street column for the city", () => {
    const headers = ["Name", "Phone", "Column 3", "Zip"];
    const rows = build(headers, [
      ["Ana", "4075550001", "12 Oak St", "32801"],
      ["Bob", "4075550002", "5 Pine Ave", "33601"],
    ]);
    expect(detectMapping(headers, rows)["Column 3"]).toBe("");
  });

  it("does not mistake a state abbreviation column for the city", () => {
    const headers = ["Name", "Phone", "Column 3", "Zip"];
    const rows = build(headers, [
      ["Ana", "4075550001", "FL", "32801"],
      ["Bob", "4075550002", "GA", "33601"],
    ]);
    expect(detectMapping(headers, rows)["Column 3"]).toBe("");
  });

  it("leaves a labelled city column alone", () => {
    const headers = ["Name", "Phone", "Column 3", "City", "Zip"];
    const rows = build(headers, [
      ["Ana", "4075550001", "whatever", "Orlando", "32801"],
      ["Bob", "4075550002", "whatever", "Tampa", "33601"],
    ]);
    const mapping = detectMapping(headers, rows);
    expect(mapping["City"]).toBe("city");
    expect(mapping["Column 3"]).toBe("");
  });

  it("infers nothing without a postcode column to anchor to", () => {
    const headers = ["Name", "Phone", "Column 3"];
    const rows = build(headers, [
      ["Ana", "4075550001", "Orlando"],
      ["Bob", "4075550002", "Tampa"],
    ]);
    expect(detectMapping(headers, rows)["Column 3"]).toBe("");
  });

  it("stays headers-only when no rows are supplied", () => {
    const headers = ["Name", "Phone", "Column 3", "Zip"];
    expect(detectMapping(headers)["Column 3"]).toBe("");
  });
});
