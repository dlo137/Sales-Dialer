import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { callAttempts, dialingSessions, leads, type DialingSession } from "@/db/schema";
import {
  cityPredicate,
  countReadyNow,
  countRemaining,
  getNextEligibleLead,
  nextRetryAvailableAt,
  rankedQueue,
} from "@/lib/dialing/engine";
import { track } from "@/lib/analytics";
import { pickupModel } from "@/lib/dialing/history";
import { decorate, type LeadRow } from "./leads";
import { activeAttemptForLead } from "./calls";
import { getSettings } from "./settings";

/**
 * Dialing sessions.
 *
 * SQLite is the source of truth for session state, so a browser refresh (or a
 * closed laptop) resumes exactly where it left off: same session, same current
 * lead, same attempt counts. Nothing about progress lives in React state.
 */

export function getSession(id: number): DialingSession | null {
  return getDb().select().from(dialingSessions).where(eq(dialingSessions.id, id)).get() ?? null;
}

export function activeSession(listId: number): DialingSession | null {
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

/**
 * The cities a session is restricted to, or null for the whole list.
 *
 * Stored as JSON text; anything unparseable is treated as "no restriction"
 * rather than silently dialing nobody.
 */
export function sessionCities(session: DialingSession): string[] | null {
  if (!session.cityFilter) return null;
  try {
    const parsed = JSON.parse(session.cityFilter);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    return parsed.filter((city): city is string => typeof city === "string");
  } catch {
    return null;
  }
}

/** Leads passed over in this session. */
export function sessionSkipped(session: DialingSession): number[] {
  if (!session.skippedLeadIds) return [];
  try {
    const parsed = JSON.parse(session.skippedLeadIds);
    return Array.isArray(parsed) ? parsed.filter((id): id is number => typeof id === "number") : [];
  } catch {
    return [];
  }
}

function writeSkipped(sessionId: number, ids: number[]): void {
  getDb()
    .update(dialingSessions)
    .set({
      skippedLeadIds: ids.length > 0 ? JSON.stringify(ids) : null,
      updatedAt: Math.floor(Date.now() / 1000),
    })
    .where(eq(dialingSessions.id, sessionId))
    .run();
}

/** Pass over a lead, so the queue moves on down the list instead of back. */
export function skipLead(sessionId: number, leadId: number): void {
  const session = getSession(sessionId);
  if (!session) return;
  const skipped = sessionSkipped(session);
  if (!skipped.includes(leadId)) writeSkipped(sessionId, [...skipped, leadId]);
}

/**
 * Resume the list's open session, or start a new one. Never duplicates.
 *
 * The dialing mode comes from settings every time dialing starts, a resumed
 * session included. A session outlives the screen and nothing in the dialer
 * changes its mode, so a session left open from yesterday would otherwise
 * ignore the setting for good — switching to Fast mode and pressing Dial went
 * on dialing manually, with nothing to say why.
 */
export function startOrResumeSession(
  listId: number,
  dialingMode?: string,
  cities?: string[] | null,
): DialingSession {
  const db = getDb();
  const now = Math.floor(Date.now() / 1000);
  const existing = activeSession(listId);
  // undefined leaves an existing session's filter alone; null clears it.
  const cityFilter = cities === undefined ? undefined : cities?.length ? JSON.stringify(cities) : null;
  const mode = dialingMode ?? getSettings().dialingMode;

  if (existing) {
    const updates: Record<string, unknown> = {
      status: "active",
      dialingMode: mode,
      updatedAt: now,
    };
    if (cityFilter !== undefined) updates.cityFilter = cityFilter;
    track("dialing_session_started", { resumed: true, dialing_mode: mode, city_filter_count: cities?.length ?? 0 });
    return (
      db
        .update(dialingSessions)
        .set(updates)
        .where(eq(dialingSessions.id, existing.id))
        .returning()
        .get() ?? existing
    );
  }

  track("dialing_session_started", { resumed: false, dialing_mode: mode, city_filter_count: cities?.length ?? 0 });
  return db
    .insert(dialingSessions)
    .values({
      listId,
      status: "active",
      dialingMode: mode,
      cityFilter: cityFilter ?? null,
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
}

export function setSessionStatus(id: number, status: "active" | "paused" | "ended") {
  const now = Math.floor(Date.now() / 1000);
  const updates: Record<string, unknown> = { status, updatedAt: now };
  if (status === "ended") {
    updates.endedAt = now;
    updates.currentLeadId = null;
    const stats = sessionStats(id);
    track("dialing_session_ended", {
      calls_made: stats.callsMade,
      reached: stats.reached,
      interested: stats.interested,
      sales: stats.sales,
      remaining: stats.remaining,
    });
  }
  return (
    getDb().update(dialingSessions).set(updates).where(eq(dialingSessions.id, id)).returning().get() ??
    null
  );
}

export function setSessionMode(id: number, dialingMode: string) {
  return (
    getDb()
      .update(dialingSessions)
      .set({ dialingMode, updatedAt: Math.floor(Date.now() / 1000) })
      .where(eq(dialingSessions.id, id))
      .returning()
      .get() ?? null
  );
}

export function setCurrentLead(id: number, leadId: number | null) {
  return (
    getDb()
      .update(dialingSessions)
      .set({ currentLeadId: leadId, updatedAt: Math.floor(Date.now() / 1000) })
      .where(eq(dialingSessions.id, id))
      .returning()
      .get() ?? null
  );
}

/**
 * Advance to the next lead.
 *
 * `advance` false is the recovery path: it keeps the current lead if that lead
 * is still callable, which is what makes a refresh mid-call safe.
 */
export function moveToNextLead(sessionId: number, advance = true): LeadRow | null {
  const session = getSession(sessionId);
  if (!session) return null;

  if (!advance && session.currentLeadId) {
    const current = getDb().select().from(leads).where(eq(leads.id, session.currentLeadId)).get();
    if (current) return decorate(current);
  }

  const cities = sessionCities(session);
  const skipped = sessionSkipped(session);

  let next = getNextEligibleLead({
    listId: session.listId,
    excludeLeadId: advance ? session.currentLeadId : null,
    cities,
    skipLeadIds: skipped,
  });

  // The pass is over once everything left has been skipped. Clear the set and
  // look again, so a second pass picks those leads up rather than the session
  // reporting the list finished while people remain uncalled.
  if (!next && skipped.length > 0) {
    writeSkipped(sessionId, []);
    next = getNextEligibleLead({
      listId: session.listId,
      excludeLeadId: advance ? session.currentLeadId : null,
      cities,
    });
  }

  setCurrentLead(sessionId, next?.id ?? null);
  return next ? decorate(next) : null;
}

/**
 * Where the dialer's forward arrow would land, without moving anything.
 *
 * Stepping through leads is browsing, not progress: no skip is recorded and no
 * attempt is counted. The leads already seen are handed over as the hold-back
 * set, so the arrow walks down the queue rather than offering the lead just
 * stepped off — and the session's own skips stay held back too, because
 * forward follows the same queue the session is working.
 *
 * Deliberately does not wrap round to the top: nothing new ahead means the
 * arrow greys out, which is what null reports. `excludeLeadId` is not used,
 * since that falls back to the excluded lead when it is the only one left.
 */
export function nextUnvisitedLead(sessionId: number, visited: number[] = []): LeadRow | null {
  const session = getSession(sessionId);
  if (!session) return null;

  const current = session.currentLeadId;
  const hold = [
    ...new Set([...sessionSkipped(session), ...visited, ...(current ? [current] : [])]),
  ];

  const next = getNextEligibleLead({
    listId: session.listId,
    cities: sessionCities(session),
    skipLeadIds: hold,
  });

  return next ? decorate(next) : null;
}

export type SessionStats = {
  callsMade: number;
  leadsCompleted: number;
  reached: number;
  noAnswers: number;
  interested: number;
  sales: number;
  /** Every live lead the session works through, within its city filter. */
  totalLeads: number;
  remaining: number;
  readyNow: number;
  averageDurationSeconds: number;
  nextRetryAt: number | null;
};

export function sessionStats(sessionId: number): SessionStats {
  const db = getDb();
  const session = getSession(sessionId);
  if (!session) {
    return {
      callsMade: 0,
      leadsCompleted: 0,
      reached: 0,
      noAnswers: 0,
      interested: 0,
      sales: 0,
      totalLeads: 0,
      remaining: 0,
      readyNow: 0,
      averageDurationSeconds: 0,
      nextRetryAt: null,
    };
  }

  const row = db
    .select({
      callsMade: sql<number>`count(*)`,
      reached: sql<number>`SUM(CASE WHEN ${callAttempts.outcome} IN ('answered','interested','follow_up','not_interested','sale','wrong_number','dnc') THEN 1 ELSE 0 END)`,
      noAnswers: sql<number>`SUM(CASE WHEN ${callAttempts.outcome} IN ('no_answer','voicemail','busy') THEN 1 ELSE 0 END)`,
      interested: sql<number>`SUM(CASE WHEN ${callAttempts.outcome} = 'interested' THEN 1 ELSE 0 END)`,
      sales: sql<number>`SUM(CASE WHEN ${callAttempts.outcome} = 'sale' THEN 1 ELSE 0 END)`,
      completed: sql<number>`COUNT(DISTINCT CASE WHEN ${callAttempts.outcome} IS NOT NULL THEN ${callAttempts.leadId} END)`,
      // Average over connected calls only — including 0-second no-answers would
      // make the number meaningless.
      avgDuration: sql<number>`AVG(CASE WHEN ${callAttempts.durationSeconds} > 0 THEN ${callAttempts.durationSeconds} END)`,
    })
    .from(callAttempts)
    .where(eq(callAttempts.sessionId, sessionId))
    .get();

  return {
    callsMade: row?.callsMade ?? 0,
    leadsCompleted: row?.completed ?? 0,
    reached: row?.reached ?? 0,
    noAnswers: row?.noAnswers ?? 0,
    interested: row?.interested ?? 0,
    sales: row?.sales ?? 0,
    totalLeads: countSessionLeads(session),
    remaining: countRemaining(session.listId, sessionCities(session)),
    readyNow: countReadyNow(session.listId, undefined, sessionCities(session)),
    averageDurationSeconds: Math.round(row?.avgDuration ?? 0),
    nextRetryAt: nextRetryAvailableAt(session.listId, undefined, sessionCities(session)),
  };
}

/**
 * Up next, in the order the dialer will call them.
 *
 * Carries the queue's own priorities rather than re-deriving them, so a lead
 * the queue moved to the front to explore says so.
 */
export function queuePreview(sessionId: number, limit = 12): LeadRow[] {
  const session = getSession(sessionId);
  if (!session) return [];
  const model = pickupModel();
  return rankedQueue({ listId: session.listId, cities: sessionCities(session) }, limit).map((entry) => ({
    ...decorate(entry.lead, model),
    priority: entry.priority,
  }));
}

/**
 * Leads the session covers, the same set `remaining` counts down from: the
 * list's live leads, narrowed to the session's cities when it has a filter.
 */
function countSessionLeads(session: DialingSession): number {
  return (
    getDb()
      .select({ count: sql<number>`count(*)` })
      .from(leads)
      .where(
        and(
          eq(leads.listId, session.listId),
          eq(leads.isArchived, false),
          cityPredicate(sessionCities(session)),
        ),
      )
      .get()?.count ?? 0
  );
}

/** Everything the dialer screen needs, in one round trip. */
export function sessionSnapshot(sessionId: number) {
  const session = getSession(sessionId);
  if (!session) return null;

  const current = session.currentLeadId
    ? getDb().select().from(leads).where(eq(leads.id, session.currentLeadId)).get()
    : null;

  const activeAttempt = current ? activeAttemptForLead(current.id) : null;
  const queue = queuePreview(sessionId);

  // The lead on screen was the head of this same queue when it was picked, and
  // stays there until a call is made. Its queue priority says whether it was an
  // exploration pick; the plain reading would not.
  const head = queue[0];
  const currentLead = current
    ? head?.id === current.id
      ? { ...decorate(current), priority: head.priority }
      : decorate(current)
    : null;

  return {
    session,
    currentLead,
    activeAttempt,
    queue,
    stats: sessionStats(sessionId),
  };
}
