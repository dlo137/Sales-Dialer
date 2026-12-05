import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { leads } from "@/db/schema";
import { track } from "@/lib/analytics";
import { analyzeRows, summarize, type AnalyzedRow, type ImportSummary } from "@/lib/imports/analyze";
import { DEFAULT_TEMPERATURE } from "@/lib/dialing/outcomes";
import { parsePhone } from "@/lib/phone";
import { parseFollowUp } from "@/lib/imports/followUp";
import type { ImportRowInput } from "@/lib/imports/types";
import type { ListLimitResult } from "@/lib/entitlements/freeTier";
import { checkListAllowed, isListLocked, listLimitResult } from "@/lib/entitlements/freeTier";
import { createList } from "./lists";
import { phoneIndexForList } from "./leads";
import { getSuppressedSet } from "./suppression";

/**
 * Import commit.
 *
 * Analysis runs against live database state (existing numbers in the target
 * list + the global suppression list) and the whole write happens in one
 * transaction, so a failure part-way through leaves nothing behind.
 */

export type AnalyzeResult = {
  rows: AnalyzedRow[];
  summary: ImportSummary;
};

export function analyzeForList(rows: ImportRowInput[], listId?: number): AnalyzeResult {
  const analyzed = analyzeRows(rows, {
    existingPhones: listId ? phoneIndexForList(listId) : new Map(),
    suppressedPhones: getSuppressedSet(),
  });
  return { rows: analyzed, summary: summarize(analyzed) };
}

export type CommitInput = {
  listId?: number;
  newListName?: string;
  description?: string;
  sourceType: string;
  originalFilename?: string;
  duplicateStrategy: "skip" | "import" | "update";
  rows: ImportRowInput[];
};

export type CommitResult = {
  ok: true;
  listId: number;
  listName: string;
  imported: number;
  updated: number;
  skipped: number;
  summary: ImportSummary;
};

function toLeadValues(listId: number, row: ImportRowInput, now: number) {
  const primary = parsePhone(row.phonePrimary ?? "");
  const secondary = parsePhone(row.phoneSecondary ?? "");
  const fullName =
    row.fullName?.trim() ||
    [row.firstName?.trim(), row.lastName?.trim()].filter(Boolean).join(" ") ||
    null;

  // A follow-up the sheet already set. It makes the lead a follow-up, the
  // same as setting one by hand: out of the automatic queue, into Follow-Ups.
  // Text that is not a date stays readable in the notes instead of vanishing.
  const followUpText = row.followUp?.trim() ?? "";
  const followUpAt = parseFollowUp(followUpText);
  const notes =
    [row.notes?.trim(), followUpText && followUpAt === null ? `Follow-up: ${followUpText}` : ""]
      .filter(Boolean)
      .join("\n") || null;

  return {
    listId,
    firstName: row.firstName?.trim() || null,
    lastName: row.lastName?.trim() || null,
    fullName,
    company: row.company?.trim() || null,
    email: row.email?.trim() || null,
    phonePrimary: primary.e164,
    phonePrimaryRaw: row.phonePrimary?.trim() || null,
    phoneSecondary: secondary.e164,
    phoneSecondaryRaw: row.phoneSecondary?.trim() || null,
    address: row.address?.trim() || null,
    city: row.city?.trim() || null,
    state: row.state?.trim() || null,
    postalCode: row.postalCode?.trim() || null,
    notes,
    followUpAt,
    // Kept as written: this is somebody else's record of the lead.
    coworkerNotes:
      row.coworkerNotes && Object.keys(row.coworkerNotes).length > 0
        ? JSON.stringify(row.coworkerNotes)
        : null,
    temperature: DEFAULT_TEMPERATURE,
    status: followUpAt !== null ? "follow_up" : "new",
    createdAt: now,
    updatedAt: now,
  };
}

export function commitImport(input: CommitInput): CommitResult | ListLimitResult {
  const db = getDb();
  const now = Math.floor(Date.now() / 1000);

  // Checked before anything is analyzed or written: a free user importing
  // into their one list is fine, a second list is not.
  let list: { id: number; name: string };
  if (input.listId) {
    if (isListLocked(input.listId)) return listLimitResult();
    list = { id: input.listId, name: "" };
  } else {
    if (!checkListAllowed().allowed) return listLimitResult();
    list = createList({
      name: input.newListName!.trim(),
      description: input.description,
      sourceType: input.sourceType,
      originalFilename: input.originalFilename,
    });
  }

  const { rows: analyzed, summary } = analyzeForList(input.rows, list.id);

  let imported = 0;
  let updated = 0;
  let skipped = 0;

  db.transaction((tx) => {
    const pending: ReturnType<typeof toLeadValues>[] = [];

    for (const entry of analyzed) {
      // Invalid rows are never written — they stay visible in the preview so
      // nothing is silently discarded.
      if (entry.status === "invalid") {
        skipped++;
        continue;
      }
      // Suppressed numbers are never imported as callable leads, no matter what
      // strategy was chosen. This is the rule that survives re-imports.
      if (entry.status === "suppressed") {
        skipped++;
        continue;
      }

      if (entry.status === "duplicate") {
        if (input.duplicateStrategy === "skip") {
          skipped++;
          continue;
        }
        if (input.duplicateStrategy === "update" && entry.duplicateOfLeadId) {
          const values = toLeadValues(list.id, entry.row, now);
          tx.update(leads)
            .set({
              firstName: values.firstName,
              lastName: values.lastName,
              fullName: values.fullName,
              company: values.company,
              email: values.email,
              phoneSecondary: values.phoneSecondary,
              phoneSecondaryRaw: values.phoneSecondaryRaw,
              address: values.address,
              city: values.city,
              state: values.state,
              postalCode: values.postalCode,
              notes: values.notes,
              // Re-importing a sheet is how colleague notes get refreshed, so
              // this path has to carry them too — leaving it out meant an
              // update silently kept the old (or empty) notes.
              coworkerNotes: values.coworkerNotes,
              updatedAt: now,
            })
            .where(eq(leads.id, entry.duplicateOfLeadId))
            .run();
          updated++;
          continue;
        }
        if (input.duplicateStrategy === "update" && entry.duplicateInFile) {
          // A duplicate of an earlier row in the same file: the first one wins.
          skipped++;
          continue;
        }
        // "import" falls through and inserts anyway.
      }

      pending.push(toLeadValues(list.id, entry.row, now));
    }

    for (let i = 0; i < pending.length; i += 200) {
      const chunk = pending.slice(i, i + 200);
      tx.insert(leads).values(chunk).run();
      imported += chunk.length;
    }
  });

  track("list_imported", {
    new_list: !input.listId,
    source_type: input.sourceType,
    duplicate_strategy: input.duplicateStrategy,
    rows: input.rows.length,
    imported,
    updated,
    skipped,
  });

  return {
    ok: true,
    listId: list.id,
    listName: list.name,
    imported,
    updated,
    skipped,
    summary,
  };
}
