import Papa from "papaparse";
import { parseXlsx } from "./xlsx";
import { startTrace } from "@/lib/debug";

/**
 * Reads a picked file into a header row plus data rows.
 *
 * CSV/TSV goes through PapaParse; XLSX through the small reader in ./xlsx.
 * Legacy .xls (the pre-2007 binary format) is rejected with an actionable
 * message rather than mis-parsed.
 */

export type ParsedSheet = {
  headers: string[];
  rows: Record<string, string>[];
  sheetName?: string;
  /** True when the sheet held more rows than the reader was willing to take. */
  truncated?: boolean;
};

export class ImportParseError extends Error {
  constructor(
    message: string,
    readonly code = "parse_failed",
  ) {
    super(message);
    this.name = "ImportParseError";
  }
}

export const SPREADSHEET_EXTENSIONS = [".csv", ".tsv", ".txt", ".xlsx", ".xlsm"];
export const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"];

export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot === -1 ? "" : filename.slice(dot).toLowerCase();
}

export function isSpreadsheet(filename: string): boolean {
  return SPREADSHEET_EXTENSIONS.includes(extensionOf(filename));
}

export function isImage(filename: string): boolean {
  return IMAGE_EXTENSIONS.includes(extensionOf(filename));
}

/** De-duplicate and fill blank header cells so every column is addressable. */
function normalizeHeaders(raw: string[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((value, index) => {
    let header = String(value ?? "").trim();
    if (!header) header = `Column ${index + 1}`;
    const count = seen.get(header) ?? 0;
    seen.set(header, count + 1);
    return count === 0 ? header : `${header} (${count + 1})`;
  });
}

/**
 * Column indexes that hold something — a header, or a value in any row.
 *
 * A column that is blank from top to bottom is an artifact of the file rather
 * than data: a trailing comma in a CSV, or a formatting-only cell in a
 * worksheet. Keeping them would turn each into a "Column N" the user is asked
 * to map. A column with a header but no values is still real, so it stays.
 */
function occupiedColumns(matrix: string[][]): number[] {
  const used: boolean[] = [];
  for (const row of matrix) {
    for (let i = 0; i < row.length; i++) {
      if (!used[i] && (row[i] ?? "").trim() !== "") used[i] = true;
    }
  }
  const kept: number[] = [];
  for (let i = 0; i < used.length; i++) if (used[i]) kept.push(i);
  return kept;
}

function toSheet(matrix: string[][], sheetName?: string, truncated?: boolean): ParsedSheet {
  const trace = startTrace("sheet");
  if (matrix.length === 0) throw new ImportParseError("That file appears to be empty.");

  const widest = matrix.reduce((max, row) => Math.max(max, row.length), 0);
  trace("start", { matrixRows: matrix.length, widestRow: widest });

  const columns = occupiedColumns(matrix);
  if (columns.length === 0) throw new ImportParseError("That file appears to be empty.");
  trace("columns kept", { of: widest, kept: columns.length });

  const headers = normalizeHeaders(columns.map((column) => matrix[0][column] ?? ""));
  const rows = matrix
    .slice(1)
    .map((row) => {
      const record: Record<string, string> = {};
      headers.forEach((header, i) => {
        record[header] = (row[columns[i]] ?? "").trim();
      });
      return record;
    })
    .filter((row) => Object.values(row).some((value) => value !== ""));
  trace("rows built", { headers: headers.length, rows: rows.length });

  if (rows.length === 0) throw new ImportParseError("No data rows were found in that file.");
  return { headers, rows, sheetName, truncated };
}

export function parseCsvText(text: string): ParsedSheet {
  const clean = text.replace(/^﻿/, "");
  const result = Papa.parse<string[]>(clean, {
    header: false,
    skipEmptyLines: "greedy",
    dynamicTyping: false,
  });

  if (result.data.length === 0) {
    throw new ImportParseError("Could not read any rows from that file.");
  }

  return toSheet(result.data.map((row) => row.map((cell) => String(cell ?? ""))));
}

export async function parseXlsxBytes(bytes: Uint8Array): Promise<ParsedSheet> {
  try {
    const { rows, sheetName, truncated } = await parseXlsx(bytes);
    return toSheet(rows, sheetName, truncated);
  } catch (error) {
    if (error instanceof ImportParseError) throw error;
    const message = error instanceof Error ? error.message : "Unknown error";
    throw new ImportParseError(
      `Could not read that spreadsheet (${message}). If it is an older .xls file, re-save it as .xlsx or .csv.`,
    );
  }
}

export function assertSupportedSpreadsheet(filename: string) {
  const ext = extensionOf(filename);
  if (ext === ".xls") {
    throw new ImportParseError(
      "Legacy .xls files are not supported. Re-save the file as .xlsx or .csv, then import again.",
      "legacy_xls",
    );
  }
  if (!isSpreadsheet(filename)) {
    throw new ImportParseError(
      `Unsupported file type "${ext || "unknown"}". Use CSV, XLSX, or a photo.`,
      "unsupported_type",
    );
  }
}
