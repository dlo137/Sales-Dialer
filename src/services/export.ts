import { desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { callAttempts } from "@/db/schema";
import { outcomeDefinition, type Outcome } from "@/lib/dialing/outcomes";
import { formatPhoneForDisplay } from "@/lib/phone";
import { allLeadsForExport } from "./leads";

/** RFC 4180 quoting — a comma, quote or newline inside a value must not break the file. */
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function formatTimestamp(seconds: number | null | undefined): string {
  if (!seconds) return "";
  const date = new Date(seconds * 1000);
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

const HEADERS = [
  "Name",
  "Company",
  "Phone",
  "Email",
  "Temperature",
  "Status",
  "Attempts",
  "Last Call",
  "Latest Outcome",
  "Notes",
];

export function exportListToCsv(listId: number): string {
  const rows = allLeadsForExport(listId);
  const ids = rows.map((r) => r.id);

  // Latest outcome per lead, fetched in one pass rather than per row.
  const latestOutcome = new Map<number, string>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    if (chunk.length === 0) continue;
    const attempts = getDb()
      .select({
        leadId: callAttempts.leadId,
        outcome: callAttempts.outcome,
        createdAt: callAttempts.createdAt,
      })
      .from(callAttempts)
      .where(inArray(callAttempts.leadId, chunk))
      .orderBy(desc(callAttempts.createdAt))
      .all();
    for (const attempt of attempts) {
      if (attempt.outcome && !latestOutcome.has(attempt.leadId)) {
        latestOutcome.set(attempt.leadId, attempt.outcome);
      }
    }
  }

  const lines = [HEADERS.join(",")];

  for (const lead of rows) {
    const outcome = latestOutcome.get(lead.id);
    const outcomeLabel = outcome ? (outcomeDefinition(outcome as Outcome)?.label ?? outcome) : "";

    lines.push(
      [
        lead.fullName ?? [lead.firstName, lead.lastName].filter(Boolean).join(" "),
        lead.company,
        formatPhoneForDisplay(lead.phonePrimary, lead.phonePrimaryRaw),
        lead.email,
        lead.temperature,
        lead.isDnc ? "Do Not Call" : lead.status,
        lead.attemptCount,
        formatTimestamp(lead.lastCallAt),
        outcomeLabel,
        lead.notes,
      ]
        .map(csvCell)
        .join(","),
    );
  }

  // Leading BOM so Excel opens UTF-8 names correctly on Windows.
  return `﻿${lines.join("\r\n")}\r\n`;
}

export function exportFilename(listName: string): string {
  const safe = listName.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "") || "leads";
  const stamp = new Date().toISOString().slice(0, 10);
  return `${safe}-${stamp}.csv`;
}

export function listCallHistoryCount(listId: number): number {
  return getDb().select().from(callAttempts).where(eq(callAttempts.listId, listId)).all().length;
}
