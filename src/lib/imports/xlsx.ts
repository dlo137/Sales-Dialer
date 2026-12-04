import JSZip from "jszip";
import { startTrace, type Trace } from "@/lib/debug";
import { NO_FORMATS, readCellFormats, textFromSerial, type CellFormats } from "./xlsxFormats";

/**
 * A small XLSX reader.
 *
 * An .xlsx file is a zip of XML, so this unzips it and pulls out the first
 * worksheet's cell values. Full-fat spreadsheet libraries assume Node streams
 * and do not run well on a phone; this handles the part that matters for lead
 * data — text, numbers and shared strings — in a few hundred bytes of logic.
 *
 * Date-formatted cells are converted back into dates. A date is stored as a
 * plain number with a format on it, and reading the number alone turned a
 * colleague's "9/11" into "45911" — see ./xlsxFormats.ts.
 *
 * Not supported (deliberately): formulas are read as their cached result,
 * which is what the sheet last showed, and the preview screen lets you fix
 * anything odd before a row is imported.
 */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeXml(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code =
        entity[1] === "x" || entity[1] === "X"
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/** Concatenate every <t> inside a fragment — shared strings may be split into runs. */
function textOf(fragment: string): string {
  let out = "";
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t\s*\/>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(fragment)) !== null) {
    out += decodeXml(match[1] ?? "");
  }
  return out;
}

/** "AA" -> 26 (zero-based column index). */
function columnIndex(ref: string): number {
  const letters = ref.replace(/\d+/g, "").toUpperCase();
  let index = 0;
  for (let i = 0; i < letters.length; i++) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return index - 1;
}

type SharedStrings = {
  get(index: number): string;
  total: number;
  decoded(): number;
};

/**
 * An index over the shared string table, decoded on demand.
 *
 * The table is workbook-wide: it holds every distinct string in the file, so a
 * large workbook carries megabytes of it while the one sheet being imported
 * may reference only a handful. Recording where each <si> begins and ends is a
 * plain substring scan that allocates nothing, and the decode — which builds a
 * JS string per entry — is deferred until a cell actually asks for that index.
 *
 * Only <si> elements with a closing tag are counted, which is what the sheet's
 * own indexes are numbered against.
 */
function sharedStringTable(xml: string | null): SharedStrings {
  if (!xml) return { get: () => "", total: 0, decoded: () => 0 };

  const starts: number[] = [];
  const ends: number[] = [];
  let at = 0;
  for (;;) {
    const open = xml.indexOf("<si>", at);
    if (open === -1) break;
    const close = xml.indexOf("</si>", open + 4);
    if (close === -1) break;
    starts.push(open + 4);
    ends.push(close);
    at = close + 5;
  }

  const cache = new Map<number, string>();
  return {
    total: starts.length,
    decoded: () => cache.size,
    get(index) {
      if (!Number.isInteger(index) || index < 0 || index >= starts.length) return "";
      const hit = cache.get(index);
      if (hit !== undefined) return hit;
      const value = textOf(xml.slice(starts[index], ends[index]));
      cache.set(index, value);
      return value;
    },
  };
}

/** Every worksheet, in workbook order, resolved through the relationships. */
async function listSheets(zip: JSZip): Promise<{ name: string; path: string }[]> {
  const workbookXml = await zip.file("xl/workbook.xml")?.async("string");
  if (!workbookXml) return [];
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");

  const targets = new Map<string, string>();
  if (relsXml) {
    const relRe = /<Relationship\b[^>]*>/gi;
    let rel: RegExpExecArray | null;
    while ((rel = relRe.exec(relsXml)) !== null) {
      const id = /Id="([^"]*)"/i.exec(rel[0])?.[1];
      const raw = /Target="([^"]*)"/i.exec(rel[0])?.[1];
      if (!id || !raw) continue;
      targets.set(id, raw.startsWith("/") ? raw.slice(1) : `xl/${raw.replace(/^\.\//, "")}`);
    }
  }

  const sheets: { name: string; path: string }[] = [];
  const sheetRe = /<sheet\b[^>]*\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = sheetRe.exec(workbookXml)) !== null) {
    const name = decodeXml(/name="([^"]*)"/i.exec(match[0])?.[1] ?? `Sheet${sheets.length + 1}`);
    const rid = /r:id="([^"]*)"/i.exec(match[0])?.[1];
    const path = rid ? targets.get(rid) : undefined;
    if (path) sheets.push({ name, path });
  }
  return sheets;
}

/**
 * Rows read from one worksheet before the reader stops.
 *
 * A lead list runs to thousands of rows. A worksheet running to hundreds of
 * thousands is formatting debris or a system export that was never meant to be
 * dialled, and reading it whole costs more memory than the phone has.
 */
export const MAX_ROWS = 50_000;

/** Guard on a partial row held between chunks; one row cannot exceed this. */
const MAX_PENDING = 4_000_000;

/** JSZip exposes internalStream at runtime but omits it from its typings. */
type StringStream = {
  on(event: "data", callback: (chunk: string) => void): StringStream;
  on(event: "end", callback: () => void): StringStream;
  on(event: "error", callback: (error: Error) => void): StringStream;
  resume(): StringStream;
  pause(): StringStream;
};

type StreamableFile = { internalStream(type: "string"): StringStream };

/**
 * One <c> element, empty (`<c r="C2" s="1"/>`) or with a body.
 *
 * The attributes are matched lazily so an empty cell ends at its own `/>`.
 * Greedy, `[^>]*` took the `/` as an attribute, missed the `/>`, and read on to
 * the next cell's `</c>` — so a formatted blank cell swallowed its neighbour,
 * whose shared-string index then showed up as the note: "61" instead of "na",
 * under the wrong person's initials, with the real cell lost.
 */
const CELL_RE = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;

/** The cell values of one row, from the XML between <row ...> and </row>. */
function parseCells(inner: string, shared: SharedStrings, formats: CellFormats): string[] {
  const cells: string[] = [];
  let match: RegExpExecArray | null;
  CELL_RE.lastIndex = 0;

  while ((match = CELL_RE.exec(inner)) !== null) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    const ref = /r="([A-Z]+\d+)"/i.exec(attrs)?.[1];
    const cellType = /t="([^"]*)"/i.exec(attrs)?.[1] ?? "n";

    let value = "";
    if (cellType === "s") {
      const index = Number(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");
      value = shared.get(index);
    } else if (cellType === "inlineStr") {
      value = textOf(body);
    } else if (cellType === "b") {
      value = /<v>1<\/v>/.test(body) ? "TRUE" : "FALSE";
    } else {
      // Numbers, dates and cached formula results all live in <v>.
      value = decodeXml(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");

      // A formula with no saved result — written by a script rather than by
      // Excel, which always saves one. Reading it as blank lost the cell: a
      // phone typed as ="9105550100" came through empty. A plain text literal
      // is its own result; anything else is kept as the formula itself, so
      // what was in the sheet is visible (and escaped again on export).
      if (value === "") {
        const formula = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(body)?.[1];
        if (formula !== undefined && formula.trim() !== "") {
          const text = decodeXml(formula).trim();
          const literal = /^"((?:[^"]|"")*)"$/.exec(text);
          value = literal ? literal[1].replace(/""/g, '"') : `=${text}`;
        }
      }

      // A whole number stored as 9.105550114E9 or 9105550114.0 is still that
      // number; write it out in plain digits so a phone column reads as one.
      const asNumber = Number(value);
      if (/[eE.]/.test(value) && Number.isInteger(asNumber) && Math.abs(asNumber) < 1e15) {
        value = String(asNumber);
      }

      // A date is a number wearing a format. Without this the cell reads as
      // its serial — "45911" where the sheet showed a day.
      const styleIndex = Number(/s="(\d+)"/i.exec(attrs)?.[1] ?? "0");
      const serial = Number(value);
      if (value !== "" && Number.isFinite(serial) && formats.isDate(styleIndex)) {
        value = textFromSerial(serial, formats.date1904);
      }
    }

    // Empty cells are omitted from the XML, so pad by column reference to
    // keep every value under its own header.
    //
    // Blank cells are never materialized. Real workbooks routinely carry a
    // stray formatting-only cell far to the right of the data (a stale
    // border, a cleared column); padding up to one out at XFD would put
    // 16,383 empty strings in every row and, once the header row is read,
    // 16,384 columns into the mapping UI.
    const trimmed = value.trim();
    if (!ref) {
      // No column reference, so position is implied by document order and
      // the slot has to be kept even when it is blank.
      cells.push(trimmed);
      continue;
    }
    if (trimmed === "") continue;

    const index = columnIndex(ref);
    while (cells.length < index) cells.push("");
    cells[index] = trimmed;
  }

  return cells;
}

/**
 * Rows from one worksheet, read as the archive inflates it.
 *
 * The worksheet is the largest part of a workbook by far — a real one reached
 * 99MB of XML, which is ~198MB once held as a JS string, on top of the zip
 * still in memory. Rows are parsed out of each chunk and the chunk dropped, so
 * what is retained is the rows themselves rather than the document they came
 * from, and reading stops as soon as `limit` rows are in hand.
 */
function readSheetRows(
  file: StreamableFile,
  shared: SharedStrings,
  formats: CellFormats,
  limit: number,
): Promise<{ rows: string[][]; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const rows: string[][] = [];
    let pending = "";
    let truncated = false;
    let settled = false;

    const stream = file.internalStream("string");

    const settle = () => {
      if (settled) return;
      settled = true;
      resolve({ rows, truncated });
    };

    stream.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });

    stream.on("end", settle);

    stream.on("data", (chunk) => {
      if (settled) return;
      pending += chunk;

      let cursor = 0;
      for (;;) {
        const close = pending.indexOf("</row>", cursor);
        if (close === -1) break;

        const open = pending.lastIndexOf("<row", close);
        if (open !== -1) {
          const gt = pending.indexOf(">", open);
          if (gt !== -1 && gt < close) {
            rows.push(parseCells(pending.slice(gt + 1, close), shared, formats));
          }
        }

        cursor = close + "</row>".length;
        if (rows.length >= limit) {
          truncated = true;
          break;
        }
      }

      pending = cursor > 0 ? pending.slice(cursor) : pending;

      if (truncated) {
        stream.pause();
        settle();
        return;
      }

      // Anything before the last "<row" can never complete a row, and must not
      // accumulate across a sheet this size.
      if (pending.length > MAX_PENDING) {
        const keep = pending.lastIndexOf("<row");
        pending = keep === -1 ? "" : pending.slice(keep);
      }
    });

    stream.resume();
  });
}

/**
 * The workbook's number formats, and which epoch its serials count from.
 *
 * A workbook with no styles part is fine: nothing is then a date, which is the
 * behaviour this reader had before formats were read at all.
 */
async function readFormats(zip: JSZip): Promise<CellFormats> {
  try {
    const stylesXml = (await zip.file("xl/styles.xml")?.async("string")) ?? null;
    const workbookXml = (await zip.file("xl/workbook.xml")?.async("string")) ?? "";
    const date1904 = /date1904="(1|true)"/i.test(workbookXml);
    return readCellFormats(stylesXml, date1904);
  } catch {
    // A malformed styles part must not cost the user their import.
    return NO_FORMATS;
  }
}

export type SheetMatrix = { rows: string[][]; sheetName: string; truncated: boolean };

export async function parseXlsx(data: Uint8Array): Promise<SheetMatrix> {
  const trace = startTrace("xlsx");
  trace("start", { bytes: data.length });

  const zip = await JSZip.loadAsync(data);
  trace("unzipped", { entries: Object.keys(zip.files).length });

  // Read before the sheets: every string cell resolves through this table.
  const sharedXml = (await zip.file("xl/sharedStrings.xml")?.async("string")) ?? null;
  trace("sharedStrings read", { chars: sharedXml?.length ?? 0 });

  const shared = sharedStringTable(sharedXml);
  trace("sharedStrings indexed", { total: shared.total });

  // Read before the sheets as well: a date cell is only a date because of the
  // format the style table gives it.
  const formats = await readFormats(zip);
  trace("cell formats read", { date1904: formats.date1904 });

  let candidates = await listSheets(zip);
  if (candidates.length === 0) {
    // A workbook without usable relationships: take the worksheets as they lie.
    candidates = zip
      .file(/xl\/worksheets\/.*\.xml$/)
      .map((entry, index) => ({ name: `Sheet${index + 1}`, path: entry.name }));
  }

  let fallback: SheetMatrix | null = null;

  for (const sheet of candidates) {
    const entry = zip.file(sheet.path);
    if (!entry) continue;

    const { rows, truncated } = await readSheetRows(
      entry as unknown as StreamableFile,
      shared,
      formats,
      MAX_ROWS,
    );
    const populated = rows.filter((row) => row.some((cell) => cell !== ""));
    trace("sheet scanned", {
      name: sheet.name,
      rows: populated.length,
      truncated,
      sharedDecoded: shared.decoded(),
    });

    // A header plus at least one row. Workbooks routinely lead with a cover or
    // a leftover empty tab, and importing that yields "no data rows" while the
    // real table sits one sheet over.
    if (populated.length >= 2) return { rows: populated, sheetName: sheet.name, truncated };
    if (!fallback) fallback = { rows: populated, sheetName: sheet.name, truncated };
  }

  // Nothing had data. Return the first readable sheet anyway so the existing
  // empty-file errors still describe what happened.
  if (fallback && fallback.rows.length > 0) return fallback;
  if (fallback) throw new Error("That sheet appears to be empty.");
  throw new Error("This workbook has no readable sheets.");
}
