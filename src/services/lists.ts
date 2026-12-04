import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { callAttempts, dialingSessions, leadLists, leads } from "@/db/schema";
import { bucketForLead, isDialSignal, LEAD_BUCKETS, leadSignals, type LeadBucket } from "@/lib/dialing/buckets";
import { TERMINAL_STATUS_SQL } from "@/lib/dialing/outcomes";
import {
  checkListAllowed,
  listLimitResult,
  unlockedListIds,
  type ListLimitResult,
} from "@/lib/entitlements/freeTier";
import { bucketRows, endOfToday, inLiveList } from "./leads";
import { getSettings } from "./settings";

export type ListWithStats = {
  id: number;
  name: string;
  description: string | null;
  sourceType: string;
  originalFilename: string | null;
  isArchived: boolean;
  /** Past the free plan's one list: shown greyed out, unusable until Pro. */
  locked: boolean;
  createdAt: number;
  updatedAt: number;
  totalLeads: number;
  /**
   * Leads still eligible to dial, retries included. Decides whether a list is
   * finished; not what the screens show as "left".
   */
  remaining: number;
  /** Leads called at least once: the Completed circle. */
  contacted: number;
  /** Leads never called: the Total leads circle, and every "left to call" on screen. */
  uncalled: number;
  completionPct: number;
  /** Share of leads called at least once, 0-100: the progress bars. */
  calledPct: number;
};

/**
 * Per-list roll-up used by the dashboard and the lists page.
 *
 * Two queries rather than correlated subqueries: drizzle renders columns
 * unqualified inside a raw `sql` template, which silently breaks correlation.
 * A grouped aggregate over a single table has no such ambiguity.
 */
export function listsWithStats(includeArchived = false): ListWithStats[] {
  const { maxAttempts } = getSettings();
  const db = getDb();

  const lists = db
    .select()
    .from(leadLists)
    .where(includeArchived ? undefined : eq(leadLists.isArchived, false))
    .orderBy(desc(leadLists.updatedAt))
    .all();

  const aggregates = db
    .select({
      listId: leads.listId,
      totalLeads: sql<number>`COUNT(*)`,
      remaining: sql<number>`SUM(CASE WHEN ${leads.isDnc} = 0
          AND ${leads.phonePrimary} IS NOT NULL AND ${leads.phonePrimary} <> ''
          AND ${leads.attemptCount} < ${maxAttempts}
          AND ${leads.status} NOT IN ${sql.raw(TERMINAL_STATUS_SQL)}
        THEN 1 ELSE 0 END)`,
      contacted: sql<number>`SUM(CASE WHEN ${leads.attemptCount} > 0 THEN 1 ELSE 0 END)`,
    })
    .from(leads)
    .where(eq(leads.isArchived, false))
    .groupBy(leads.listId)
    .all();

  const byList = new Map(aggregates.map((a) => [a.listId, a]));
  const unlocked = unlockedListIds();

  // Usable lists first, locked ones last; most recently updated first within
  // each. The sort is stable, so the query's order holds inside each group.
  const ordered =
    unlocked === null
      ? lists
      : [...lists].sort((a, b) => Number(!unlocked.has(a.id)) - Number(!unlocked.has(b.id)));

  return ordered.map((list) => {
    const stats = byList.get(list.id);
    const totalLeads = stats?.totalLeads ?? 0;
    const remaining = stats?.remaining ?? 0;
    const contacted = stats?.contacted ?? 0;

    return {
      id: list.id,
      name: list.name,
      description: list.description,
      sourceType: list.sourceType,
      originalFilename: list.originalFilename,
      isArchived: list.isArchived,
      locked: unlocked !== null && !unlocked.has(list.id),
      createdAt: list.createdAt,
      updatedAt: list.updatedAt,
      totalLeads,
      remaining,
      contacted,
      uncalled: totalLeads - contacted,
      calledPct: totalLeads === 0 ? 0 : Math.round((contacted / totalLeads) * 100),
      completionPct:
        totalLeads === 0 ? 0 : Math.round(((totalLeads - remaining) / totalLeads) * 100),
    };
  });
}

export function getList(id: number) {
  return getDb().select().from(leadLists).where(eq(leadLists.id, id)).get() ?? null;
}

export function getListWithStats(id: number): ListWithStats | null {
  return listsWithStats(true).find((l) => l.id === id) ?? null;
}

export type LeadList = typeof leadLists.$inferSelect;
export type ListCreated = { ok: true; list: LeadList };

/**
 * A new list. On the free plan a list past the first is still made, but
 * locked: see `isListLocked`. Imports and duplicates check the limit first.
 */
export function createList(input: {
  name: string;
  description?: string | null;
  sourceType?: string;
  originalFilename?: string | null;
}): LeadList {
  const now = Math.floor(Date.now() / 1000);
  return getDb()
    .insert(leadLists)
    .values({
      name: input.name,
      description: input.description || null,
      sourceType: input.sourceType ?? "manual",
      originalFilename: input.originalFilename ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
}

export function updateList(
  id: number,
  patch: { name?: string; description?: string | null; isArchived?: boolean },
) {
  const updates: Record<string, unknown> = { updatedAt: Math.floor(Date.now() / 1000) };
  if (patch.name !== undefined) updates.name = patch.name;
  if (patch.description !== undefined) updates.description = patch.description;
  if (patch.isArchived !== undefined) updates.isArchived = patch.isArchived;

  return getDb().update(leadLists).set(updates).where(eq(leadLists.id, id)).returning().get() ?? null;
}

/** Cascades to leads, attempts, notes and sessions via foreign keys. */
export function deleteList(id: number): boolean {
  const result = getDb().delete(leadLists).where(eq(leadLists.id, id)).run();
  return result.changes > 0;
}

/**
 * Copy a list's leads into a fresh list, resetting call progress so the copy
 * can be worked from scratch. DNC leads are carried over as DNC — never reset.
 */
export function duplicateList(id: number, newName?: string): ListCreated | ListLimitResult | null {
  const db = getDb();
  const source = getList(id);
  if (!source) return null;
  if (!checkListAllowed().allowed) return listLimitResult();

  const now = Math.floor(Date.now() / 1000);
  const copy = db
    .insert(leadLists)
    .values({
      name: newName?.trim() || `${source.name} (copy)`,
      description: source.description,
      sourceType: source.sourceType,
      originalFilename: source.originalFilename,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();

  const sourceLeads = db.select().from(leads).where(eq(leads.listId, id)).all();

  for (let i = 0; i < sourceLeads.length; i += 200) {
    const chunk = sourceLeads.slice(i, i + 200);
    db.insert(leads)
      .values(
        chunk.map((lead) => ({
          listId: copy.id,
          firstName: lead.firstName,
          lastName: lead.lastName,
          fullName: lead.fullName,
          company: lead.company,
          email: lead.email,
          phonePrimary: lead.phonePrimary,
          phonePrimaryRaw: lead.phonePrimaryRaw,
          phoneSecondary: lead.phoneSecondary,
          phoneSecondaryRaw: lead.phoneSecondaryRaw,
          address: lead.address,
          city: lead.city,
          state: lead.state,
          postalCode: lead.postalCode,
          notes: lead.notes,
          temperature: lead.temperature,
          // Fresh call progress, but suppression status is preserved.
          status: lead.isDnc ? "dnc" : "new",
          attemptCount: 0,
          lastCallAt: null,
          nextAttemptAt: null,
          lastOutcome: null,
          isDnc: lead.isDnc,
          isArchived: false,
          followUpAt: null,
          followUpNote: null,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .run();
  }

  return { ok: true, list: copy };
}

/** Dashboard counters. */
export function dashboardStats() {
  const db = getDb();
  const startOfDay = Math.floor(new Date(new Date().setHours(0, 0, 0, 0)).getTime() / 1000);
  const { maxAttempts } = getSettings();

  const callsToday =
    db
      .select({ count: sql<number>`count(*)` })
      .from(callAttempts)
      .where(sql`${callAttempts.createdAt} >= ${startOfDay}`)
      .get()?.count ?? 0;

  const reachedToday =
    db
      .select({ count: sql<number>`count(*)` })
      .from(callAttempts)
      .where(
        and(
          sql`${callAttempts.createdAt} >= ${startOfDay}`,
          sql`${callAttempts.outcome} IN ('answered','interested','follow_up','not_interested','sale','wrong_number','dnc')`,
        ),
      )
      .get()?.count ?? 0;

  const followUps =
    db
      .select({ count: sql<number>`count(*)` })
      .from(leads)
      .where(and(sql`${leads.followUpAt} IS NOT NULL`, eq(leads.isArchived, false)))
      .get()?.count ?? 0;

  const remaining =
    db
      .select({ count: sql<number>`count(*)` })
      .from(leads)
      .where(
        and(
          eq(leads.isArchived, false),
          eq(leads.isDnc, false),
          sql`${leads.phonePrimary} IS NOT NULL AND ${leads.phonePrimary} <> ''`,
          sql`${leads.attemptCount} < ${maxAttempts}`,
          sql`${leads.status} NOT IN ${sql.raw(TERMINAL_STATUS_SQL)}`,
        ),
      )
      .get()?.count ?? 0;

  const totalLists =
    db
      .select({ count: sql<number>`count(*)` })
      .from(leadLists)
      .where(eq(leadLists.isArchived, false))
      .get()?.count ?? 0;

  const totalLeads =
    db
      .select({ count: sql<number>`count(*)` })
      .from(leads)
      .where(eq(leads.isArchived, false))
      .get()?.count ?? 0;

  return { totalLists, totalLeads, callsToday, reachedToday, followUps, remaining };
}

export type OutcomeBreakdown = {
  /** Calls recorded for these leads: this app's attempts plus the dials written on the sheet. */
  totalCalls: number;
  /** This app's own call attempts, all time. */
  appCalls: number;
  /** This app's call attempts placed since midnight, with or without an outcome. */
  callsToday: number;
  /** Dials the uploaded sheet records: one per readable comment, notes and colleague columns. */
  sheetCalls: number;
  /** Leads per bucket, each lead counted once (see lib/dialing/buckets.ts). */
  buckets: Record<LeadBucket, number>;
  /** Scheduled follow-ups due by the end of today, overdue ones included. */
  callbacksDue: number;
  /** Leads this app has not called yet. Drops by one as each new lead is called. */
  uncalled: number;
  /** Leads this app has called at least once: the "called" filter. */
  called: number;
  /** Leads currently held back as skipped in open dialing sessions. */
  skipped: number;
};

/**
 * Where the leads of one list (or every list when null) stand.
 *
 * Reads the list as a whole, not just today, so a sheet straight off the
 * import shows what the team already recorded on it.
 */
export function listOutcomeBreakdown(listId: number | null): OutcomeBreakdown {
  const db = getDb();
  // The same cut-off as the "due_today" filter the Callbacks bubble opens.
  const endOfDay = endOfToday();

  const buckets = Object.fromEntries(LEAD_BUCKETS.map((bucket) => [bucket, 0])) as Record<LeadBucket, number>;
  let callbacksDue = 0;
  let sheetCalls = 0;
  let called = 0;
  let uncalled = 0;

  for (const lead of bucketRows(listId)) {
    const bucket = bucketForLead(lead);
    if (bucket) buckets[bucket] += 1;
    if (lead.followUpAt !== null && lead.followUpAt < endOfDay) callbacksDue += 1;
    if (lead.attemptCount > 0) called += 1;
    else uncalled += 1;
    sheetCalls += leadSignals(lead).filter((signal) => isDialSignal(signal.kind)).length;
  }

  const appCalls =
    db
      .select({ count: sql<number>`count(*)` })
      .from(callAttempts)
      .innerJoin(leads, eq(callAttempts.leadId, leads.id))
      .where(
        and(eq(leads.isArchived, false), listId === null ? inLiveList() : eq(callAttempts.listId, listId)),
      )
      .get()?.count ?? 0;

  // Since midnight, so the home screen moves with every call made today.
  const startOfDay = endOfDay - 24 * 60 * 60;
  const callsToday =
    db
      .select({ count: sql<number>`count(*)` })
      .from(callAttempts)
      .innerJoin(leads, eq(callAttempts.leadId, leads.id))
      .where(
        and(
          eq(leads.isArchived, false),
          listId === null ? inLiveList() : eq(callAttempts.listId, listId),
          sql`${callAttempts.createdAt} >= ${startOfDay}`,
        ),
      )
      .get()?.count ?? 0;

  // Skips are stored per session as a set of lead ids with no time of their
  // own, and the set empties when a pass wraps round. So this is what open
  // sessions are holding back right now, not every skip ever pressed.
  const sessions = db
    .select({ skippedLeadIds: dialingSessions.skippedLeadIds })
    .from(dialingSessions)
    .where(
      and(
        sql`${dialingSessions.status} != 'ended'`,
        listId === null ? undefined : eq(dialingSessions.listId, listId),
      ),
    )
    .all();

  let skipped = 0;
  for (const session of sessions) {
    try {
      const ids = session.skippedLeadIds ? JSON.parse(session.skippedLeadIds) : [];
      if (Array.isArray(ids)) skipped += ids.length;
    } catch {
      // A malformed set is treated as empty, as sessionSkipped does.
    }
  }

  return {
    totalCalls: appCalls + sheetCalls,
    appCalls,
    callsToday,
    sheetCalls,
    buckets,
    callbacksDue,
    uncalled,
    called,
    skipped,
  };
}

/** Upcoming follow-ups for the dashboard, soonest first. */
export function upcomingFollowUps(limit = 8) {
  return getDb()
    .select({
      id: leads.id,
      listId: leads.listId,
      listName: leadLists.name,
      fullName: leads.fullName,
      company: leads.company,
      phonePrimary: leads.phonePrimary,
      phonePrimaryRaw: leads.phonePrimaryRaw,
      followUpAt: leads.followUpAt,
      followUpNote: leads.followUpNote,
      temperature: leads.temperature,
    })
    .from(leads)
    .innerJoin(leadLists, eq(leads.listId, leadLists.id))
    .where(and(sql`${leads.followUpAt} IS NOT NULL`, eq(leads.isArchived, false)))
    .orderBy(leads.followUpAt)
    .limit(limit)
    .all();
}

/** An unfinished session for this list, so "Start Dialing" resumes it. */
export function activeSessionForList(listId: number) {
  return (
    getDb()
      .select()
      .from(dialingSessions)
      .where(and(eq(dialingSessions.listId, listId), sql`${dialingSessions.status} != 'ended'`))
      .orderBy(desc(dialingSessions.id))
      .limit(1)
      .get() ?? null
  );
}
