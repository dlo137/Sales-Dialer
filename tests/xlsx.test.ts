import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { parseXlsx } from "@/lib/imports/xlsx";
import { parseCsvText } from "@/lib/imports/spreadsheet";

/**
 * The XLSX reader is hand-written, so it gets direct coverage of the parts that
 * actually bite: shared strings, gaps in a row, inline strings, and entities.
 */

type Cell = { value: string; type?: "s" | "inlineStr" | "n" };

/** Build a minimal but structurally real .xlsx in memory. */
async function makeWorkbook(
  rows: Cell[][],
  sharedStrings: string[] = [],
  sheetName = "Sheet1",
): Promise<Uint8Array> {
  const zip = new JSZip();

  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
  );

  if (sharedStrings.length > 0) {
    zip.file(
      "xl/sharedStrings.xml",
      `<?xml version="1.0"?><sst>${sharedStrings.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`,
    );
  }

  const letter = (i: number) => String.fromCharCode(65 + i);
  const sheetXml = rows
    .map((cells, rowIndex) => {
      const cellXml = cells
        .map((cell, colIndex) => {
          if (cell.value === "") return "";
          const ref = `${letter(colIndex)}${rowIndex + 1}`;
          if (cell.type === "inlineStr") {
            return `<c r="${ref}" t="inlineStr"><is><t>${cell.value}</t></is></c>`;
          }
          const t = cell.type === "s" ? ' t="s"' : "";
          return `<c r="${ref}"${t}><v>${cell.value}</v></c>`;
        })
        .join("");
      return `<row r="${rowIndex + 1}">${cellXml}</row>`;
    })
    .join("");

  zip.file("xl/worksheets/sheet1.xml", `<?xml version="1.0"?><worksheet><sheetData>${sheetXml}</sheetData></worksheet>`);

  return zip.generateAsync({ type: "uint8array" });
}

describe("xlsx reader", () => {
  it("reads shared strings into the right cells", async () => {
    const shared = ["Name", "Phone", "Marcus Webb", "(407) 555-0142"];
    const bytes = await makeWorkbook(
      [
        [{ value: "0", type: "s" }, { value: "1", type: "s" }],
        [{ value: "2", type: "s" }, { value: "3", type: "s" }],
      ],
      shared,
    );

    const { rows, sheetName } = await parseXlsx(bytes);
    expect(sheetName).toBe("Sheet1");
    expect(rows[0]).toEqual(["Name", "Phone"]);
    expect(rows[1]).toEqual(["Marcus Webb", "(407) 555-0142"]);
  });

  it("keeps columns aligned when a cell is empty", async () => {
    const shared = ["Name", "Company", "Phone", "Ana", "4075550001"];
    // Ana has no company: the B cell is absent from the XML entirely.
    const bytes = await makeWorkbook(
      [
        [{ value: "0", type: "s" }, { value: "1", type: "s" }, { value: "2", type: "s" }],
        [{ value: "3", type: "s" }, { value: "" }, { value: "4", type: "s" }],
      ],
      shared,
    );

    const { rows } = await parseXlsx(bytes);
    expect(rows[1]).toEqual(["Ana", "", "4075550001"]);
    // The phone must land under "Phone", not shift left into "Company".
    expect(rows[1][2]).toBe("4075550001");
  });

  it("reads inline strings", async () => {
    const bytes = await makeWorkbook([
      [{ value: "Header", type: "inlineStr" }],
      [{ value: "Inline value", type: "inlineStr" }],
    ]);
    const { rows } = await parseXlsx(bytes);
    expect(rows[1][0]).toBe("Inline value");
  });

  it("reads a phone number stored as a plain number", async () => {
    const bytes = await makeWorkbook([
      [{ value: "Phone", type: "inlineStr" }],
      [{ value: "4075551212" }],
    ]);
    const { rows } = await parseXlsx(bytes);
    expect(rows[1][0]).toBe("4075551212");
  });

  it("decodes XML entities", async () => {
    const bytes = await makeWorkbook(
      [[{ value: "0", type: "s" }], [{ value: "1", type: "s" }]],
      ["Company", "Smith &amp; Sons &lt;Roofing&gt;"],
    );
    const { rows } = await parseXlsx(bytes);
    expect(rows[1][0]).toBe("Smith & Sons <Roofing>");
  });

  it("drops fully blank rows", async () => {
    const bytes = await makeWorkbook([
      [{ value: "Name", type: "inlineStr" }],
      [{ value: "" }],
      [{ value: "Real", type: "inlineStr" }],
    ]);
    const { rows } = await parseXlsx(bytes);
    expect(rows).toHaveLength(2);
    expect(rows[1][0]).toBe("Real");
  });

  it("rejects something that is not a workbook", async () => {
    await expect(parseXlsx(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow();
  });
});

describe("csv reader", () => {
  it("parses headers and rows", () => {
    const sheet = parseCsvText("Name,Phone\nAna,(407) 555-0001\n");
    expect(sheet.headers).toEqual(["Name", "Phone"]);
    expect(sheet.rows[0]).toEqual({ Name: "Ana", Phone: "(407) 555-0001" });
  });

  it("handles quoted commas inside a value", () => {
    const sheet = parseCsvText('Name,Company\n"Alvarez, Rosa","Rosa\'s Bakery"\n');
    expect(sheet.rows[0].Name).toBe("Alvarez, Rosa");
    expect(sheet.rows[0].Company).toBe("Rosa's Bakery");
  });

  it("strips a UTF-8 byte order mark from the first header", () => {
    const sheet = parseCsvText("﻿Name,Phone\nAna,4075550001\n");
    expect(sheet.headers[0]).toBe("Name");
  });

  it("names blank header cells so every column stays addressable", () => {
    const sheet = parseCsvText("Name,,Phone\nAna,x,4075550001\n");
    expect(sheet.headers).toEqual(["Name", "Column 2", "Phone"]);
  });

  it("de-duplicates repeated headers", () => {
    const sheet = parseCsvText("Phone,Phone\n1,2\n");
    expect(sheet.headers).toEqual(["Phone", "Phone (2)"]);
  });

  it("skips blank lines", () => {
    const sheet = parseCsvText("Name,Phone\nAna,4075550001\n\n\nBob,4075550002\n");
    expect(sheet.rows).toHaveLength(2);
  });

  it("refuses a file with no data rows", () => {
    expect(() => parseCsvText("Name,Phone\n")).toThrow(/No data rows/);
  });
});
