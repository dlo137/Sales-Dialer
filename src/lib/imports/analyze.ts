import { parsePhone } from "@/lib/phone";
import type { ImportRowInput } from "@/lib/imports/types";

/**
 * Turns edited preview rows into a decision for each one: valid, invalid,
 * duplicate, or suppressed.
 *
 * Nothing is discarded silently — every rejected row keeps its original data
 * and a human-readable reason, and the UI shows all of them.
 */

export type RowStatus = "valid" | "invalid" | "duplicate" | "suppressed";

export type AnalyzedRow = {
  index: number;
  row: ImportRowInput;
  status: RowStatus;
  /** E.164 primary number, when it could be normalized. */
  phoneE164: string | null;
  phoneDisplay: string;
  phoneSecondaryE164: string | null;
  /** Why the row was rejected, or a warning on an otherwise-valid row. */
  message?: string;
  /** Id of the lead this row duplicates, when known. */
  duplicateOfLeadId?: number;
  /** True when the duplicate is another row in this same file. */
  duplicateInFile?: boolean;
};

export type ImportSummary = {
  rowsDetected: number;
  valid: number;
  invalid: number;
  duplicates: number;
  suppressed: number;
};

export type AnalyzeContext = {
  /** Normalized numbers already in the target list -> lead id. */
  existingPhones: Map<string, number>;
  /** Globally suppressed / DNC numbers. */
  suppressedPhones: Set<string>;
};

function hasAnyName(row: ImportRowInput): boolean {
  return Boolean(row.fullName?.trim() || row.firstName?.trim() || row.lastName?.trim());
}

export function analyzeRows(rows: ImportRowInput[], ctx: AnalyzeContext): AnalyzedRow[] {
  const seenInFile = new Map<string, number>();

  return rows.map((row, index) => {
    const primary = parsePhone(row.phonePrimary ?? "");
    const secondary = row.phoneSecondary?.trim() ? parsePhone(row.phoneSecondary) : null;

    const base = {
      index,
      row,
      phoneE164: primary.e164,
      phoneDisplay: primary.display,
      phoneSecondaryE164: secondary?.e164 ?? null,
    };

    if (!primary.valid) {
      return {
        ...base,
        status: "invalid" as const,
        message: row.phonePrimary?.trim()
          ? `${primary.reason ?? "Invalid phone number"}: "${row.phonePrimary.trim()}"`
          : "No phone number",
      };
    }

    // A good number with no name is still a lead worth calling: it imports and
    // shows as "Unnamed lead" everywhere. Flagged, so it can be named first.
    const nameless = !hasAnyName(row) && !row.company?.trim();
    const warning = nameless ? { message: "No name — will import as “Unnamed lead”" } : {};

    // DNC wins over everything: a suppressed number stays suppressed no matter
    // how many later spreadsheets contain it.
    if (ctx.suppressedPhones.has(primary.e164!)) {
      return {
        ...base,
        status: "suppressed" as const,
        message: "On the Do Not Call / suppression list",
      };
    }

    const existingLeadId = ctx.existingPhones.get(primary.e164!);
    if (existingLeadId !== undefined) {
      return {
        ...base,
        status: "duplicate" as const,
        message: "Already in this list",
        duplicateOfLeadId: existingLeadId,
      };
    }

    const earlierRow = seenInFile.get(primary.e164!);
    if (earlierRow !== undefined) {
      return {
        ...base,
        status: "duplicate" as const,
        message: `Same number as row ${earlierRow + 1} in this file`,
        duplicateInFile: true,
      };
    }

    seenInFile.set(primary.e164!, index);
    return { ...base, ...warning, status: "valid" as const };
  });
}

export function summarize(analyzed: AnalyzedRow[]): ImportSummary {
  const summary: ImportSummary = {
    rowsDetected: analyzed.length,
    valid: 0,
    invalid: 0,
    duplicates: 0,
    suppressed: 0,
  };
  for (const row of analyzed) {
    if (row.status === "valid") summary.valid++;
    else if (row.status === "invalid") summary.invalid++;
    else if (row.status === "duplicate") summary.duplicates++;
    else if (row.status === "suppressed") summary.suppressed++;
  }
  return summary;
}
