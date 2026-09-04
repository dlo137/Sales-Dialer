import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { MAX_ROWS, parseXlsx } from "@/lib/imports/xlsx";
import { parseCsvText, parseXlsxBytes } from "@/lib/imports/spreadsheet";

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

  it("ignores a formatting-only cell far to the right of the data", async () => {
    // Excel leaves these behind constantly (a stale border, a cleared column).
    // Padding out to XFD used to produce 16,384 columns, which the mapping UI
    // then tried to draw a row apiece for.
    const zip = new JSZip();
    zip.file(
      "xl/workbook.xml",
      `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Leads" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    );
    zip.file(
      "xl/_rels/workbook.xml.rels",
      `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    );
    zip.file(
      "xl/worksheets/sheet1.xml",
      `<?xml version="1.0"?><worksheet><sheetData>` +
        `<row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1" t="inlineStr"><is><t>Phone</t></is></c><c r="XFD1" s="1"/></row>` +
        `<row r="2"><c r="A2" t="inlineStr"><is><t>Ana</t></is></c><c r="B2"><v>4075550001</v></c></row>` +
        `</sheetData></worksheet>`,
    );
    const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });

    const started = Date.now();
    const { rows } = await parseXlsx(bytes);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(rows[0]).toEqual(["Name", "Phone"]);
    expect(rows[1]).toEqual(["Ana", "4075550001"]);
  });

  it("keeps the sheet narrow once a stray column is parsed", async () => {
    const bytes = await makeWorkbook([
      [{ value: "Phone", type: "inlineStr" }],
      [{ value: "4075551212" }],
    ]);
    const sheet = await parseXlsxBytes(bytes);
    expect(sheet.headers).toEqual(["Phone"]);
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

describe("empty column handling", () => {
  it("drops a column that is blank in the header and every row", () => {
    // A trailing comma on every CSV line used to become a "Column 3" the user
    // was asked to map.
    const sheet = parseCsvText("Name,Phone,\nAna,4075550001,\nBob,4075550002,\n");
    expect(sheet.headers).toEqual(["Name", "Phone"]);
  });

  it("keeps a column that has a header but no values", () => {
    const sheet = parseCsvText("Name,Phone,Notes\nAna,4075550001,\n");
    expect(sheet.headers).toEqual(["Name", "Phone", "Notes"]);
  });

  it("keeps a blank-headed column that holds data", () => {
    const sheet = parseCsvText("Name,,Phone\nAna,x,4075550001\n");
    expect(sheet.headers).toEqual(["Name", "Column 2", "Phone"]);
    expect(sheet.rows[0]["Column 2"]).toBe("x");
  });
});

/** A workbook with several sheets, each given as raw <row> XML. */
async function multiSheetWorkbook(sheets: { name: string; rowsXml: string }[], sst?: string) {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
      sheets
        .map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join("") +
      `</sheets></workbook>`,
  );
  // Excel writes these in arbitrary order, with styles and themes mixed in.
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0"?><Relationships><Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      sheets
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
        )
        .join("") +
      `</Relationships>`,
  );
  sheets.forEach((s, i) => {
    zip.file(
      `xl/worksheets/sheet${i + 1}.xml`,
      `<?xml version="1.0"?><worksheet><sheetData>${s.rowsXml}</sheetData></worksheet>`,
    );
  });
  if (sst) zip.file("xl/sharedStrings.xml", sst);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

const inline = (ref: string, value: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;

describe("sheet selection", () => {
  it("skips a leading sheet that has no data rows", async () => {
    // The workbook leads with a near-empty tab; the table is one sheet over.
    const bytes = await multiSheetWorkbook([
      { name: "Cover", rowsXml: `<row r="1">${inline("A1", "Team Sheet")}</row>` },
      {
        name: "Leads",
        rowsXml:
          `<row r="1">${inline("A1", "Name")}${inline("B1", "Phone")}</row>` +
          `<row r="2">${inline("A2", "Ana")}<c r="B2"><v>4075550001</v></c></row>`,
      },
    ]);
    const { rows, sheetName } = await parseXlsx(bytes);
    expect(sheetName).toBe("Leads");
    expect(rows[0]).toEqual(["Name", "Phone"]);
    expect(rows[1]).toEqual(["Ana", "4075550001"]);
  });

  it("still uses the first sheet when none has data, so the error stays accurate", async () => {
    const bytes = await multiSheetWorkbook([
      { name: "Cover", rowsXml: `<row r="1">${inline("A1", "Nothing here")}</row>` },
      { name: "Other", rowsXml: `<row r="1">${inline("A1", "Also nothing")}</row>` },
    ]);
    await expect(parseXlsxBytes(bytes)).rejects.toThrow(/No data rows/);
  });
});

describe("shared strings", () => {
  it("decodes only the entries the chosen sheet references", async () => {
    // Mirrors the file that hung on device: a workbook-wide table of ~120k
    // strings feeding a sheet that uses two of them.
    const parts: string[] = [];
    for (let i = 0; i < 120_000; i++) parts.push(`<si><t>Contact number ${i} &amp; Co</t></si>`);
    const sst = `<?xml version="1.0"?><sst>${parts.join("")}</sst>`;
    expect(sst.length).toBeGreaterThan(4_000_000);

    const bytes = await multiSheetWorkbook(
      [
        {
          name: "Leads",
          rowsXml:
            `<row r="1"><c r="A1" t="s"><v>0</v></c>${inline("B1", "Phone")}</row>` +
            `<row r="2"><c r="A2" t="s"><v>7</v></c><c r="B2"><v>4075550001</v></c></row>`,
        },
      ],
      sst,
    );

    const started = Date.now();
    const { rows } = await parseXlsx(bytes);
    const elapsed = Date.now() - started;

    expect(rows[0][0]).toBe("Contact number 0 & Co");
    expect(rows[1][0]).toBe("Contact number 7 & Co");
    // Decoding all 120k would dominate; only two are ever needed.
    expect(elapsed).toBeLessThan(3000);
  }, 60000);
});

describe("very large worksheets", () => {
  /** A worksheet far bigger than the row cap, with non-ASCII throughout. */
  async function hugeSheet(rowCount: number) {
    const zip = new JSZip();
    zip.file(
      "xl/workbook.xml",
      `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Big" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    );
    zip.file(
      "xl/_rels/workbook.xml.rels",
      `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    );
    const parts = [`<row r="1">${inline("A1", "Name")}${inline("B1", "Phone")}</row>`];
    for (let i = 0; i < rowCount; i++) {
      const r = i + 2;
      // Accented and multi-byte characters land on chunk boundaries at this size.
      parts.push(
        `<row r="${r}">${inline(`A${r}`, `José Ñuñez ${i} — café ☎`)}<c r="B${r}"><v>${4075550000 + i}</v></c></row>`,
      );
    }
    zip.file(
      "xl/worksheets/sheet1.xml",
      `<?xml version="1.0"?><worksheet><sheetData>${parts.join("")}</sheetData></worksheet>`,
    );
    return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  }

  it("stops at the row cap and reports it", async () => {
    const bytes = await hugeSheet(MAX_ROWS + 500);
    const { rows, truncated } = await parseXlsx(bytes);
    expect(truncated).toBe(true);
    expect(rows).toHaveLength(MAX_ROWS);
    expect(rows[0]).toEqual(["Name", "Phone"]);
  }, 180000);

  it("decodes multi-byte characters split across stream chunks", async () => {
    const bytes = await hugeSheet(20000);
    const { rows, truncated } = await parseXlsx(bytes);
    expect(truncated).toBe(false);
    expect(rows).toHaveLength(20001);
    // Sample across the sheet: a mangled chunk boundary shows up as a
    // replacement character or a dropped byte.
    for (const i of [1, 500, 7777, 19999, 20000]) {
      expect(rows[i][0]).toBe(`José Ñuñez ${i - 1} — café ☎`);
      expect(rows[i][1]).toBe(String(4075550000 + i - 1));
    }
  }, 180000);
});
