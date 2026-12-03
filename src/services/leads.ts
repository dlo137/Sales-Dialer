import { and, asc, desc, eq, inArray, isNotNull, like, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { callAttempts, leadLists, leadNotes, leads, type Lead } from "@/db/schema";
import {
  cityPredicate,
  dialablePredicate,
  HAS_EVIDENCE,
  PLAIN,
  RANKING_COLUMNS,
} from "@/lib/dialing/engine";
import { bucketForLead, type LeadBucket } from "@/lib/dialing/buckets";
import { pickupModel } from "@/lib/dialing/history";
import type { PickupModel } from "@/lib/dialing/model";
import { DEFAULT_TEMPERATURE, TERMINAL_STATUS_SQL } from "@/lib/dialing/outcomes";
import { rankLead, scoreLead, type LeadPriority } from "@/lib/dialing/priority";
import { formatPhoneForDisplay, parsePhone, phoneSearchKey } from "@/lib/phone";
import type { LeadFieldsInput, LeadQuery } from "@/services/types";
import { getSettings } from "./settings";
import { suppressPhone } from "./suppression";

/**
 * Lead reads and writes.
 *
 * All filtering, searching and paging happens in SQLite — the UI never pulls a
 * whole list into memory, which is what keeps a several-thousand-row list
 * responsive.
 */

export type LeadRow = Lead & {
  phoneDisplay: string;
  phoneSecondaryDisplay: string;
  /**
   * Where this lead sits in the calling order, and why.
   *
   * Derived on read rather than stored, so it follows the comments and the
   * call history without anything having to remember to recalculate it. The
   * estimate comes from the same model the queue orders on — see
   * lib/dialing/priority.ts and lib/dialing/history.ts.
   */
  priority: LeadPriority;
};

/** Pass `model` when decorating many rows, so it is looked up once. */
export function decorate(lead: Lead, model: PickupModel = pickupModel()): LeadRow {
  return {
    ...lead,
    phoneDisplay: formatPhoneForDisplay(lead.phonePrimary, lead.phonePrimaryRaw),
    phoneSecondaryDisplay: formatPhoneForDisplay(lead.phoneSecondary, lead.phoneSecondaryRaw),
    priority: scoreLead(lead, model),
  };
}

function searchPredicate(term: string): SQL | undefined {
  const value = term.trim();
  if (!value) return undefined;

  const wildcard = `%${value.toLowerCase()}%`;
  const clauses: (SQL | undefined)[] = [
    like(sql`lower(${leads.fullName})`, wildcard),
    like(sql`lower(${leads.firstName})`, wildcard),
    like(sql`lower(${leads.lastName})`, wildcard),
    like(sql`lower(${leads.company})`, wildcard),
    like(sql`lower(${leads.email})`, wildcard),
  ];

  // Digits typed into the search box should match a number regardless of how it
  // was formatted on either side.
  const digits = phoneSearchKey(value);
  if (digits.length >= 3) {
    const digitsWildcard = `%${digits}%`;
    clauses.push(
      like(
        sql`replace(replace(replace(replace(replace(COALESCE(${leads.phonePrimary},''),'+',''),'-',''),' ',''),'(',''),')','')`,
        digitsWildcard,
      ),
      like(
        sql`replace(replace(replace(replace(replace(COALESCE(${leads.phoneSecondary},''),'+',''),'-',''),' ',''),'(',''),')','')`,
        digitsWildcard,
      ),
    );
  }

  return or(...clauses);
}

/** Unix seconds at the end of today, local time. "Due today" means before this. */
export function endOfToday(): number {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return Math.floor(start.getTime() / 1000) + 24 * 60 * 60;
}

function filterPredicate(filter: LeadQuery["filter"], maxAttempts: number): SQL | undefined {
  switch (filter) {
    case "uncalled":
      return eq(leads.attemptCount, 0);
    case "called":
      return sql`${leads.attemptCount} > 0`;
    case "answered":
      return sql`${leads.lastOutcome} IN ('answered','interested','follow_up','not_interested','sale')`;
    case "unanswered":
      return sql`${leads.lastOutcome} IN ('no_answer','voicemail','busy','other')`;
    case "attempt_1":
      return eq(leads.attemptCount, 1);
    case "attempt_2":
      return sql`${leads.attemptCount} >= ${maxAttempts}`;
    case "hot":
      return eq(leads.temperature, "hot");
    case "warm":
      return eq(leads.temperature, "warm");
    case "cold":
      return eq(leads.temperature, "cold");
    case "follow_up":
      return or(eq(leads.status, "follow_up"), isNotNull(leads.followUpAt));
    case "due_today":
      return and(isNotNull(leads.followUpAt), sql`${leads.followUpAt} < ${endOfToday()}`);
    case "completed":
      return sql`${leads.status} IN ${sql.raw(TERMINAL_STATUS_SQL)}`;
    case "dnc":
      return eq(leads.isDnc, true);
    case "all":
    default:
      return undefined;
  }
}

function orderBy(sort: LeadQuery["sort"], direction: LeadQuery["direction"]) {
  const dir = direction === "desc" ? desc : asc;
  switch (sort) {
    case "name":
      return [dir(sql`lower(COALESCE(${leads.fullName}, ${leads.lastName}, ''))`)];
    case "company":
      return [dir(sql`lower(COALESCE(${leads.company}, ''))`)];
    case "status":
      return [dir(leads.status)];
    case "attempts":
      return [dir(leads.attemptCount)];
    case "temperature":
      // Meaningful order rather than alphabetical.
      return [dir(sql`CASE ${leads.temperature} WHEN 'hot' THEN 0 WHEN 'warm' THEN 1 WHEN 'cold' THEN 2 ELSE 3 END`)];
    case "last_call":
      return [dir(sql`COALESCE(${leads.lastCallAt}, 0)`)];
    case "created":
    default:
      return [dir(leads.id)];
  }
}

/** A lead's place in the list, before the lead itself is fetched. */
type ListPlace = {
  id: number;
  /** The dialer will never call this lead, so it sorts below everyone it will. */
  closed: boolean;
  rate: number;
  attemptCount: number;
  readyAt: number;
};

/**
 * One page of leads, best chance of a pickup first.
 *
 * The estimate is the one the dialer's queue orders on (../lib/dialing/engine),
 * and it cannot be computed in SQL — it reads the comments — so the ranking
 * columns come back, are ranked here, and only the page's own leads are then
 * fetched whole.
 *
 * Leads the dialer will never call go below every lead it will: DNC, closed
 * out, out of attempts, no usable number, suppressed, or closed by a
 * teammate's note. Ties break as they do in the queue: fewer attempts, then
 * the retry that came due first, then import order.
 *
 * Attempt passes are not the outer key here, as they are in the queue. The
 * list answers "who is likeliest to pick up", so a lead on its second attempt
 * with the better chance sits above a first-attempt lead with a worse one,
 * even though the dialer finishes the first pass before starting the second.
 */
function pickupPage(where: SQL | undefined, query: LeadQuery, maxAttempts: number, model: PickupModel): Lead[] {
  const db = getDb();
  const columns = {
    ...RANKING_COLUMNS,
    closed: sql<number>`CASE WHEN ${dialablePredicate(maxAttempts)} THEN 0 ELSE 1 END`,
  };
  const offset = (query.page - 1) * query.pageSize;
  const direction = query.direction === "asc" ? -1 : 1;

  // Leads with no comment and no call of ours all share one estimate, so SQL
  // already has them in final order on the tie-breaks alone, and no more of
  // them can reach this page than the page reaches. Only the rest are read in
  // full — the same bounded read the queue makes.
  const commented = db.select(columns).from(leads).where(and(where, HAS_EVIDENCE)).all();
  const plain = db
    .select(columns)
    .from(leads)
    .where(and(where, PLAIN))
    .orderBy(
      asc(columns.closed),
      asc(leads.attemptCount),
      asc(sql`COALESCE(${leads.nextAttemptAt}, 0)`),
      asc(leads.id),
    )
    .limit(offset + query.pageSize)
    .all();

  const places: ListPlace[] = [...commented, ...plain].map((row) => {
    const { rate, excluded } = rankLead(row, model);
    return {
      id: row.id,
      closed: row.closed === 1 || excluded !== null,
      rate,
      attemptCount: row.attemptCount,
      readyAt: row.nextAttemptAt ?? 0,
    };
  });

  places.sort((a, b) => {
    if (a.closed !== b.closed) return a.closed ? 1 : -1;
    if (a.rate !== b.rate) return direction * (b.rate - a.rate);
    if (a.attemptCount !== b.attemptCount) return a.attemptCount - b.attemptCount;
    if (a.readyAt !== b.readyAt) return a.readyAt - b.readyAt;
    return a.id - b.id;
  });

  const ids = places.slice(offset, offset + query.pageSize).map((place) => place.id);
  if (ids.length === 0) return [];

  const byId = new Map(
    db.select().from(leads).where(inArray(leads.id, ids)).all().map((lead) => [lead.id, lead]),
  );
  // A lead deleted between the two reads simply is not on the page.
  return ids.flatMap((id) => byId.get(id) ?? []);
}

export type LeadPage = {
  rows: LeadRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

/**
 * What the outcome buckets need to know about every live lead, in one list or
 * all of them. Buckets read the sheet's comments, which SQL can't interpret,
 * so they are worked out here rather than in a WHERE clause.
 */
/**
 * Leads that belong to a list the app still shows. "Every list" on the home
 * screen leaves archived lists out, so its counts must too, or the circles
 * disagree with the list totals beside them.
 */
export function inLiveList(): SQL {
  return inArray(
    leads.listId,
    getDb().select({ id: leadLists.id }).from(leadLists).where(eq(leadLists.isArchived, false)),
  );
}

export function bucketRows(listId: number | null) {
  return getDb()
    .select({
      id: leads.id,
      status: leads.status,
      isDnc: leads.isDnc,
      lastOutcome: leads.lastOutcome,
      followUpAt: leads.followUpAt,
      notes: leads.notes,
      coworkerNotes: leads.coworkerNotes,
      attemptCount: leads.attemptCount,
    })
    .from(leads)
    .where(and(eq(leads.isArchived, false), listId === null ? inLiveList() : eq(leads.listId, listId)))
    .all();
}

export function leadIdsInBucket(listId: number, bucket: LeadBucket): number[] {
  return bucketRows(listId)
    .filter((lead) => bucketForLead(lead) === bucket)
    .map((lead) => lead.id);
}

export function queryLeads(listId: number, query: LeadQuery): LeadPage {
  const db = getDb();
  const { maxAttempts } = getSettings();
  const model = pickupModel();

  const where = and(
    eq(leads.listId, listId),
    eq(leads.isArchived, false),
    searchPredicate(query.search ?? ""),
    filterPredicate(query.filter, maxAttempts),
    query.bucket ? inArray(leads.id, leadIdsInBucket(listId, query.bucket)) : undefined,
    cityPredicate(query.cities),
  );

  const total =
    db.select({ count: sql<number>`count(*)` }).from(leads).where(where).get()?.count ?? 0;

  const rows =
    query.sort === "pickup"
      ? pickupPage(where, query, maxAttempts, model)
      : db
          .select()
          .from(leads)
          .where(where)
          .orderBy(...orderBy(query.sort, query.direction))
          .limit(query.pageSize)
          .offset((query.page - 1) * query.pageSize)
          .all();

  return {
    rows: rows.map((row) => decorate(row, model)),
    total,
    page: query.page,
    pageSize: query.pageSize,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}

export function getLead(id: number): LeadRow | null {
  const row = getDb().select().from(leads).where(eq(leads.id, id)).get();
  return row ? decorate(row) : null;
}

export function getLeadHistory(leadId: number) {
  return getDb()
    .select()
    .from(callAttempts)
    .where(eq(callAttempts.leadId, leadId))
    .orderBy(desc(callAttempts.createdAt))
    .all();
}

export function getLeadNotes(leadId: number) {
  return getDb()
    .select()
    .from(leadNotes)
    .where(eq(leadNotes.leadId, leadId))
    .orderBy(desc(leadNotes.createdAt))
    .all();
}

export function addNote(leadId: number, body: string, callAttemptId?: number) {
  const now = Math.floor(Date.now() / 1000);
  return getDb()
    .insert(leadNotes)
    .values({ leadId, body, callAttemptId: callAttemptId ?? null, createdAt: now, updatedAt: now })
    .returning()
    .get();
}

/**
 * Patch a lead. Phone edits are re-normalized here so a hand-typed number gets
 * the same treatment as an imported one — there is no path into the database
 * that skips normalization.
 */
export function updateLead(id: number, patch: LeadFieldsInput): LeadRow | null {
  const db = getDb();
  const existing = db.select().from(leads).where(eq(leads.id, id)).get();
  if (!existing) return null;

  const updates: Record<string, unknown> = { updatedAt: Math.floor(Date.now() / 1000) };

  const simple = [
    "firstName",
    "lastName",
    "fullName",
    "company",
    "email",
    "address",
    "city",
    "state",
    "postalCode",
    "notes",
    "temperature",
    "status",
    "isArchived",
    "followUpAt",
    "followUpNote",
  ] as const;

  for (const key of simple) {
    if (patch[key] !== undefined) updates[key] = patch[key];
  }

  if (patch.phonePrimary !== undefined) {
    const parsed = parsePhone(patch.phonePrimary ?? "");
    updates.phonePrimary = parsed.e164;
    updates.phonePrimaryRaw = patch.phonePrimary ?? null;
  }
  if (patch.phoneSecondary !== undefined) {
    const parsed = parsePhone(patch.phoneSecondary ?? "");
    updates.phoneSecondary = parsed.e164;
    updates.phoneSecondaryRaw = patch.phoneSecondary ?? null;
  }

  // Marking DNC always suppresses the number globally, not just this row.
  if (patch.isDnc !== undefined) {
    updates.isDnc = patch.isDnc;
    if (patch.isDnc) {
      updates.status = "dnc";
      updates.nextAttemptAt = null;
      const phone = (updates.phonePrimary as string | null) ?? existing.phonePrimary;
      if (phone) suppressPhone(phone, "Marked Do Not Call");
    }
  }

  const updated = db.update(leads).set(updates).where(eq(leads.id, id)).returning().get();
  return updated ? decorate(updated) : null;
}

/** Explicitly finish a lead so the queue skips it, regardless of attempts left. */
export function completeLead(id: number, status = "completed"): LeadRow | null {
  const updated = getDb()
    .update(leads)
    .set({ status, nextAttemptAt: null, updatedAt: Math.floor(Date.now() / 1000) })
    .where(eq(leads.id, id))
    .returning()
    .get();
  return updated ? decorate(updated) : null;
}

export function setFollowUp(id: number, followUpAt: number | null, note?: string): LeadRow | null {
  const updates: Record<string, unknown> = {
    followUpAt,
    updatedAt: Math.floor(Date.now() / 1000),
  };
  if (note !== undefined) updates.followUpNote = note || null;
  if (followUpAt) updates.status = "follow_up";

  const updated = getDb().update(leads).set(updates).where(eq(leads.id, id)).returning().get();
  return updated ? decorate(updated) : null;
}

export function createLead(listId: number, patch: LeadFieldsInput): LeadRow {
  const now = Math.floor(Date.now() / 1000);
  const primary = parsePhone(patch.phonePrimary ?? "");
  const secondary = parsePhone(patch.phoneSecondary ?? "");
  const fullName =
    patch.fullName?.trim() ||
    [patch.firstName?.trim(), patch.lastName?.trim()].filter(Boolean).join(" ") ||
    null;

  const row = getDb()
    .insert(leads)
    .values({
      listId,
      firstName: patch.firstName ?? null,
      lastName: patch.lastName ?? null,
      fullName,
      company: patch.company ?? null,
      email: patch.email ?? null,
      phonePrimary: primary.e164,
      phonePrimaryRaw: patch.phonePrimary ?? null,
      phoneSecondary: secondary.e164,
      phoneSecondaryRaw: patch.phoneSecondary ?? null,
      address: patch.address ?? null,
      city: patch.city ?? null,
      state: patch.state ?? null,
      postalCode: patch.postalCode ?? null,
      notes: patch.notes ?? null,
      temperature: patch.temperature ?? DEFAULT_TEMPERATURE,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();

  return decorate(row);
}

export function deleteLead(id: number): boolean {
  return getDb().delete(leads).where(eq(leads.id, id)).run().changes > 0;
}

/** Existing normalized numbers in a list, for duplicate detection at import. */
export function phoneIndexForList(listId: number): Map<string, number> {
  const rows = getDb()
    .select({ id: leads.id, phone: leads.phonePrimary })
    .from(leads)
    .where(and(eq(leads.listId, listId), isNotNull(leads.phonePrimary)))
    .all();

  const map = new Map<string, number>();
  for (const row of rows) {
    if (row.phone && !map.has(row.phone)) map.set(row.phone, row.id);
  }
  return map;
}

/** Every lead in a list, for CSV export. */
export function allLeadsForExport(listId: number) {
  return getDb()
    .select()
    .from(leads)
    .where(eq(leads.listId, listId))
    .orderBy(asc(leads.id))
    .all();
}

/**
 * Distinct cities in a list with their lead counts, commonest first.
 *
 * Counted in SQL rather than by reading the list into memory: an imported list
 * runs to tens of thousands of rows, and this feeds a picker that opens on
 * every visit to the screen.
 */
export function citiesForList(listId: number): { city: string; count: number }[] {
  const normalized = sql<string>`TRIM(COALESCE(${leads.city}, ''))`;
  return getDb()
    .select({ city: normalized, count: sql<number>`count(*)` })
    .from(leads)
    .where(and(eq(leads.listId, listId), eq(leads.isArchived, false)))
    .groupBy(normalized)
    .orderBy(desc(sql`count(*)`), asc(normalized))
    .all();
}
