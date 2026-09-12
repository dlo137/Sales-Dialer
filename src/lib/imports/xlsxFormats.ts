/**
 * Which cells hold a date rather than a number.
 *
 * A date in a spreadsheet is a number with a format on it: 2025-09-11 is
 * stored as 45911, and only the format says it is a day. Reading the number
 * and stopping there turned a colleague's "9/11" into "45911" — the note
 * became a five-digit number, which is worse than useless on a lead.
 *
 * So the formats are read too. `styles.xml` maps a cell's style index to a
 * number-format id, and the id maps to a format code, either one of Excel's
 * builtins or a custom one declared in the same file.
 */

/**
 * Builtin format ids that mean a date or a time.
 *
 * 14-22 are the date and time formats every workbook has; 45-47 are elapsed
 * times; 27-36 and 50-58 are the East Asian date formats, which are builtins
 * in their own locales and turn up in sheets built there.
 */
const BUILTIN_DATE_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51,
  52, 53, 54, 55, 56, 57, 58,
]);

/**
 * Does a custom format code describe a date or a time?
 *
 * Quoted literals, escaped characters and bracketed sections come out first:
 * `0.00"m"` is a number that happens to mention a month letter, and
 * `[$-409]` is a locale tag, not a day. What is left is checked for the
 * tokens that only ever mean date or time parts.
 */
export function isDateFormatCode(code: string): boolean {
  const bare = code
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^\]]*\]/g, "");
  return /[ymdhs]/i.test(bare);
}

export type CellFormats = {
  /** True when the cell's style index carries a date or time format. */
  isDate(styleIndex: number): boolean;
  /** Workbooks made on the old Mac epoch count days from 1904 instead. */
  date1904: boolean;
};

export const NO_FORMATS: CellFormats = { isDate: () => false, date1904: false };

/**
 * Read the style table into a "does this style mean a date" lookup.
 *
 * `cellXfs` is an ordered list, and a cell's `s="N"` is an index into it, so
 * the order the `xf` elements appear in is the whole of the mapping.
 */
export function readCellFormats(stylesXml: string | null, date1904: boolean): CellFormats {
  if (!stylesXml) return { isDate: () => false, date1904 };

  const dateFormatIds = new Set(BUILTIN_DATE_IDS);

  // Custom formats first: they can override a builtin id as well as add new ones.
  const numFmtRe = /<numFmt\b[^>]*\/?>/gi;
  let fmt: RegExpExecArray | null;
  while ((fmt = numFmtRe.exec(stylesXml)) !== null) {
    const id = Number(/numFmtId="(\d+)"/i.exec(fmt[0])?.[1]);
    const code = /formatCode="([^"]*)"/i.exec(fmt[0])?.[1];
    if (!Number.isFinite(id) || code === undefined) continue;
    if (isDateFormatCode(code)) dateFormatIds.add(id);
    else dateFormatIds.delete(id);
  }

  const block = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/i.exec(stylesXml)?.[1] ?? "";
  const styleFormats: number[] = [];
  const xfRe = /<xf\b[^>]*>/gi;
  let xf: RegExpExecArray | null;
  while ((xf = xfRe.exec(block)) !== null) {
    styleFormats.push(Number(/numFmtId="(\d+)"/i.exec(xf[0])?.[1] ?? 0));
  }

  return {
    isDate: (styleIndex: number) => dateFormatIds.has(styleFormats[styleIndex] ?? -1),
    date1904,
  };
}

/**
 * A serial number as the day it stands for.
 *
 * Whole days become a date, a fraction becomes a time, and a serial carrying
 * both becomes both — which is as close to what the sheet showed as is worth
 * getting. Reproducing the exact format code would be a second spreadsheet
 * engine, and the point here is only that a note reads as a note.
 *
 * The 1900 epoch starts at day 1 on 1900-01-01 and counts a 29th of February
 * that never happened, which is why the base is the 30th of December 1899.
 * Serials below 61 land a day early because of that phantom day; a note
 * written in 1900 is not a case worth carrying code for.
 */
export function textFromSerial(serial: number, date1904: boolean): string {
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const days = Math.floor(serial);
  const millis = Math.round((serial - days) * 86_400_000);
  const at = new Date(base + days * 86_400_000 + millis);
  if (Number.isNaN(at.getTime())) return String(serial);

  const pad = (value: number) => String(value).padStart(2, "0");
  const date = `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;
  const time = `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}`;

  // A serial under one is a time of day with no date attached to it.
  if (days === 0) return time;
  return millis === 0 ? date : `${date} ${time}`;
}
