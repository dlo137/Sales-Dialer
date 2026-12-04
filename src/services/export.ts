import { asc, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { callAttempts, leads } from "@/db/schema";
import { pickedUp, stateAfter } from "@/lib/dialing/history";
import { isOutcome, outcomeDefinition, type Outcome } from "@/lib/dialing/outcomes";
import { formatPhoneForDisplay } from "@/lib/phone";
import { allLeadsForExport } from "./leads";

/**
 * A phone number as this app writes one: "+44 20 7946 0958", "(910) 555-0100".
 * Starts with "+" but is not a formula, so it is left alone.
 */
const PHONE_LIKE = /^\+[\d\s().\-]+$/;

/**
 * One CSV cell: RFC 4180 quoting, and formula injection defused.
 *
 * Imported names and notes are other people's text. Excel and Google Sheets
 * run a cell that starts with = + - @ (or a tab or carriage return before
 * one) as a formula — `=HYPERLINK(...)` in a lead's name becomes a live link
 * the moment the export is opened. A leading apostrophe makes the spreadsheet
 * show the text as written instead of running it (OWASP's recommendation).
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && !PHONE_LIKE.test(text)) text = `'${text}`;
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

export function exportFilename(listName: string, kind: "leads" | "calls" = "leads"): string {
  const safe = listName.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "") || "leads";
  const stamp = new Date().toISOString().slice(0, 10);
  return kind === "calls" ? `${safe}-calls-${stamp}.csv` : `${safe}-${stamp}.csv`;
}

/** Unix seconds as ISO 8601 in UTC, so the file means the same thing anywhere. */
function isoUtc(seconds: number | null | undefined): string {
  return seconds ? new Date(seconds * 1000).toISOString() : "";
}

/** The area code of a North American E.164 number, or "". */
function areaCode(e164: string | null | undefined): string {
  return e164 && /^\+1\d{10}$/.test(e164) ? e164.slice(2, 5) : "";
}

const CALL_HEADERS = [
  "attempt_id",
  "lead_id",
  "attempt_number",
  "line",
  "phone_dialed",
  "area_code",
  "provider",
  "outcome",
  "picked_up",
  "previous_outcome",
  "state_before_from_calls",
  "provider_status",
  "started_at_utc",
  "answered_at_utc",
  "ended_at_utc",
  "duration_seconds",
  "lead_imported_at_utc",
  "city",
  "state",
  "postal_code",
  "team_notes_at_export",
  "coworker_notes_at_export",
];

/**
 * Every call on a list, one row per attempt, for analysing what gets picked up.
 *
 * The lead export keeps only each lead's latest outcome, which is exactly the
 * wrong shape for that: the question is what happened on each call given what
 * came before it. So this writes each attempt in the order it was made, with
 * the previous finished outcome alongside and the state the pickup model would
 * have put the lead in from our own calls alone.
 *
 * Times are the app's own records, in UTC. `answered_at_utc` comes from the
 * provider and is also set when a voicemail picks up; `picked_up` is the
 * disposition, which is what the model counts. Team notes are as they stand
 * today — a re-import can rewrite them after a call — and are labelled so.
 */
export function exportCallHistoryCsv(listId: number): string {
  const rows = getDb()
    .select({
      attempt: callAttempts,
      phoneSecondary: leads.phoneSecondary,
      leadCreatedAt: leads.createdAt,
      city: leads.city,
      state: leads.state,
      postalCode: leads.postalCode,
      notes: leads.notes,
      coworkerNotes: leads.coworkerNotes,
    })
    .from(callAttempts)
    .innerJoin(leads, eq(leads.id, callAttempts.leadId))
    .where(eq(callAttempts.listId, listId))
    .orderBy(asc(callAttempts.leadId), asc(callAttempts.attemptNumber), asc(callAttempts.id))
    .all();

  const lines = [CALL_HEADERS.join(",")];
  let leadId: number | null = null;
  let previous: Outcome | null = null;

  for (const row of rows) {
    const a = row.attempt;
    if (a.leadId !== leadId) {
      leadId = a.leadId;
      previous = null;
    }
    const outcome = isOutcome(a.outcome) ? a.outcome : null;
    const picked = outcome ? pickedUp(outcome) : null;
    const alternate = Boolean(row.phoneSecondary) && a.phoneNumber === row.phoneSecondary;

    lines.push(
      [
        a.id,
        a.leadId,
        a.attemptNumber,
        alternate ? "alternate" : "primary",
        a.phoneNumber,
        areaCode(a.phoneNumber),
        a.provider,
        a.outcome ?? "",
        picked === null ? "" : picked,
        previous ?? "",
        stateAfter(previous),
        a.providerStatus,
        isoUtc(a.startedAt ?? a.createdAt),
        isoUtc(a.answeredAt),
        isoUtc(a.endedAt),
        a.durationSeconds,
        isoUtc(row.leadCreatedAt),
        row.city,
        row.state,
        row.postalCode,
        row.notes,
        row.coworkerNotes,
      ]
        .map(csvCell)
        .join(","),
    );

    if (outcome) previous = outcome;
  }

  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export function listCallHistoryCount(listId: number): number {
  return getDb().select().from(callAttempts).where(eq(callAttempts.listId, listId)).all().length;
}
