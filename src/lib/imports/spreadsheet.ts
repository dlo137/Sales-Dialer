import Papa from "papaparse";
import { parseXlsx } from "./xlsx";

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

function toSheet(matrix: string[][], sheetName?: string): ParsedSheet {
  if (matrix.length === 0) throw new ImportParseError("That file appears to be empty.");

  const headers = normalizeHeaders(matrix[0]);
  const rows = matrix
    .slice(1)
    .map((row) => {
      const record: Record<string, string> = {};
      headers.forEach((header, i) => {
        record[header] = (row[i] ?? "").trim();
      });
      return record;
    })
    .filter((row) => Object.values(row).some((value) => value !== ""));

  if (rows.length === 0) throw new ImportParseError("No data rows were found in that file.");
  return { headers, rows, sheetName };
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
    const { rows, sheetName } = await parseXlsx(bytes);
    return toSheet(rows, sheetName);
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
