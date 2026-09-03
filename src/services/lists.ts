import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { callAttempts, dialingSessions, leadLists, leads } from "@/db/schema";
import { TERMINAL_STATUS_SQL } from "@/lib/dialing/outcomes";
import { getSettings } from "./settings";

export type ListWithStats = {
  id: number;
  name: string;
  description: string | null;
  sourceType: string;
  originalFilename: string | null;
  isArchived: boolean;
  createdAt: number;
  updatedAt: number;
  totalLeads: number;
  remaining: number;
  contacted: number;
  completionPct: number;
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

  return lists.map((list) => {
    const stats = byList.get(list.id);
    const totalLeads = stats?.totalLeads ?? 0;
    const remaining = stats?.remaining ?? 0;

    return {
      id: list.id,
      name: list.name,
      description: list.description,
      sourceType: list.sourceType,
      originalFilename: list.originalFilename,
      isArchived: list.isArchived,
      createdAt: list.createdAt,
      updatedAt: list.updatedAt,
      totalLeads,
      remaining,
      contacted: stats?.contacted ?? 0,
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

export function createList(input: {
  name: string;
  description?: string | null;
  sourceType?: string;
  originalFilename?: string | null;
}) {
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
export function duplicateList(id: number, newName?: string) {
  const db = getDb();
  const source = getList(id);
  if (!source) return null;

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

  return copy;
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
