import JSZip from "jszip";

/**
 * A small XLSX reader.
 *
 * An .xlsx file is a zip of XML, so this unzips it and pulls out the first
 * worksheet's cell values. Full-fat spreadsheet libraries assume Node streams
 * and do not run well on a phone; this handles the part that matters for lead
 * data — text, numbers and shared strings — in a few hundred bytes of logic.
 *
 * Not supported (deliberately): formulas are read as their cached result, and
 * date-formatted cells come through as their underlying serial number. Neither
 * appears in a phone list, and the preview screen lets you fix anything odd.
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

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const items: string[] = [];
  const re = /<si>([\s\S]*?)<\/si>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    items.push(textOf(match[1]));
  }
  return items;
}

/** The first worksheet, resolved through the workbook relationships. */
async function firstSheet(zip: JSZip): Promise<{ xml: string; name: string } | null> {
  const workbookXml = await zip.file("xl/workbook.xml")?.async("string");
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");

  let name = "Sheet1";
  let target: string | null = null;

  if (workbookXml) {
    const sheetMatch = /<sheet\b[^>]*\/?>/i.exec(workbookXml);
    if (sheetMatch) {
      name = decodeXml(/name="([^"]*)"/i.exec(sheetMatch[0])?.[1] ?? name);
      const rid = /r:id="([^"]*)"/i.exec(sheetMatch[0])?.[1];
      if (rid && relsXml) {
        const relMatch = new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*>`, "i").exec(relsXml);
        const rawTarget = relMatch ? /Target="([^"]*)"/i.exec(relMatch[0])?.[1] : null;
        if (rawTarget) {
          target = rawTarget.startsWith("/")
            ? rawTarget.slice(1)
            : `xl/${rawTarget.replace(/^\.\//, "")}`;
        }
      }
    }
  }

  const candidates = [target, "xl/worksheets/sheet1.xml"].filter(Boolean) as string[];
  for (const path of candidates) {
    const xml = await zip.file(path)?.async("string");
    if (xml) return { xml, name };
  }

  // Last resort: whichever worksheet the archive happens to contain.
  const any = zip.file(/xl\/worksheets\/.*\.xml$/)[0];
  if (any) return { xml: await any.async("string"), name };
  return null;
}

export type SheetMatrix = { rows: string[][]; sheetName: string };

export async function parseXlsx(data: Uint8Array): Promise<SheetMatrix> {
  const zip = await JSZip.loadAsync(data);
  const sheet = await firstSheet(zip);
  if (!sheet) throw new Error("This workbook has no readable sheets.");

  const shared = parseSharedStrings(
    (await zip.file("xl/sharedStrings.xml")?.async("string")) ?? null,
  );

  const rows: string[][] = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  const cellRe = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;

  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(sheet.xml)) !== null) {
    const cells: string[] = [];
    let cellMatch: RegExpExecArray | null;
    cellRe.lastIndex = 0;

    while ((cellMatch = cellRe.exec(rowMatch[1])) !== null) {
      const attrs = cellMatch[1] ?? "";
      const body = cellMatch[2] ?? "";
      const ref = /r="([A-Z]+\d+)"/i.exec(attrs)?.[1];
      const cellType = /t="([^"]*)"/i.exec(attrs)?.[1] ?? "n";

      let value = "";
      if (cellType === "s") {
        const index = Number(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");
        value = shared[index] ?? "";
      } else if (cellType === "inlineStr") {
        value = textOf(body);
      } else if (cellType === "b") {
        value = /<v>1<\/v>/.test(body) ? "TRUE" : "FALSE";
      } else {
        // Numbers, dates and cached formula results all live in <v>.
        value = decodeXml(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");
      }

      // Empty cells are omitted from the XML, so pad by column reference to
      // keep every value under its own header.
      const index = ref ? columnIndex(ref) : cells.length;
      while (cells.length < index) cells.push("");
      cells[index] = value.trim();
    }

    rows.push(cells);
  }

  const nonEmpty = rows.filter((row) => row.some((cell) => cell !== ""));
  if (nonEmpty.length === 0) throw new Error("That sheet appears to be empty.");

  return { rows: nonEmpty, sheetName: sheet.name };
}
