import { and, asc, eq, inArray, isNull, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { leads, suppressionList, type Lead } from "@/db/schema";
import { getSettings } from "@/services/settings";
import { TERMINAL_STATUSES } from "./outcomes";
import { checkEligibility, type EligibilityResult } from "./rules";

/**
 * The queue engine.
 *
 * Everything about "who do we call next, and may we call them" lives here. The
 * SQL mirrors the pure rules in ./rules.ts, and `assertDialable` re-checks a
 * lead against those same rules immediately before a call is placed — the
 * browser's idea of the queue is never trusted.
 */

export type QueueOptions = {
  listId: number;
  /** Lead to hold back, normally the one just dialed, so nobody is called twice in a row. */
  excludeLeadId?: number | null;
  /** Leads already passed over in this session, so skipping walks the list. */
  skipLeadIds?: number[] | null;
  nowSeconds?: number;
  /** Cities to dial within. Null or empty means the whole list. */
  cities?: string[] | null;
};

/**
 * Restrict to a set of cities, matching how the import screen groups them:
 * trimmed text, with "" standing for leads that have no city at all.
 *
 * Returns undefined for "no restriction" so it composes into `and()` without
 * a special case at every call site.
 */
export function cityPredicate(cities?: string[] | null): SQL | undefined {
  if (!cities || cities.length === 0) return undefined;

  const normalized = sql`TRIM(COALESCE(${leads.city}, ''))`;
  const named = cities.filter((city) => city !== "");
  const clauses: SQL[] = [];

  if (named.length > 0) clauses.push(inArray(normalized, named));
  if (named.length !== cities.length) clauses.push(sql`${normalized} = ''`);

  if (clauses.length === 0) return undefined;
  return clauses.length === 1 ? clauses[0] : or(...clauses)!;
}

/**
 * WHERE clause for "this lead may be auto-dialed right now".
 *
 * Kept as a single composable predicate so the queue query, the remaining
 * count and the queue preview can never drift apart.
 */
function eligibilityPredicate(
  listId: number,
  maxAttempts: number,
  nowSeconds: number,
  cities?: string[] | null,
): SQL {
  const suppressed = getDb()
    .select({ phone: suppressionList.phoneNumber })
    .from(suppressionList);

  return and(
    eq(leads.listId, listId),
    eq(leads.isArchived, false),
    eq(leads.isDnc, false),
    // A lead with no normalizable number can never be dialed.
    sql`${leads.phonePrimary} IS NOT NULL AND ${leads.phonePrimary} <> ''`,
    notInArray(leads.status, TERMINAL_STATUSES as unknown as string[]),
    sql`${leads.attemptCount} < ${maxAttempts}`,
    or(isNull(leads.nextAttemptAt), sql`${leads.nextAttemptAt} <= ${nowSeconds}`),
    notInArray(leads.phonePrimary, suppressed),
    cityPredicate(cities),
  )!;
}

/**
 * Ordering that produces the required pass-based behaviour:
 *
 *   John #1, Sarah #1, Mike #1, ... then John #2, Sarah #2, Mike #2
 *
 * Sorting by attempt_count first drains every first attempt before any second
 * attempt starts; `next_attempt_at` then keeps a retry from jumping the queue.
 */
function queueOrder(shuffle: boolean) {
  return shuffle
    ? [asc(leads.attemptCount), sql`RANDOM()`]
    : [asc(leads.attemptCount), asc(sql`COALESCE(${leads.nextAttemptAt}, 0)`), asc(leads.id)];
}

/** The next lead to dial, or null when the list is finished for now. */
export function getNextEligibleLead({
  listId,
  excludeLeadId,
  nowSeconds = Math.floor(Date.now() / 1000),
  cities,
  skipLeadIds,
}: QueueOptions): Lead | null {
  const { shuffleEnabled, maxAttempts } = getSettings();
  const base = eligibilityPredicate(listId, maxAttempts, nowSeconds, cities);

  // Skipped leads come out of the running order entirely. Holding back only
  // the lead on screen made the queue alternate between two people forever:
  // skip A and B is next, skip B and A is next again.
  const skipped = skipLeadIds?.length ? notInArray(leads.id, skipLeadIds) : undefined;
  const where = and(base, excludeLeadId ? ne(leads.id, excludeLeadId) : undefined, skipped)!;

  const row = getDb()
    .select()
    .from(leads)
    .where(where)
    .orderBy(...queueOrder(shuffleEnabled))
    .limit(1)
    .get();

  // Holding a lead back is only a tie-breaker: if they are the only one left,
  // they are still callable (the retry delay already spaced the attempts out).
  //
  // Skips are not a tie-breaker and survive this fallback. Dropping them here
  // would hand back someone already passed over, and would also hide the
  // "everyone has been skipped" case that starts the next pass.
  if (!row && excludeLeadId) {
    return (
      getDb()
        .select()
        .from(leads)
        .where(and(base, skipped)!)
        .orderBy(...queueOrder(shuffleEnabled))
        .limit(1)
        .get() ?? null
    );
  }

  return row ?? null;
}

/** Up-next preview for the dialer sidebar. */
export function getQueuePreview(
  listId: number,
  limit = 12,
  nowSeconds = Math.floor(Date.now() / 1000),
  cities?: string[] | null,
): Lead[] {
  const { shuffleEnabled, maxAttempts } = getSettings();
  return getDb()
    .select()
    .from(leads)
    .where(eligibilityPredicate(listId, maxAttempts, nowSeconds, cities))
    .orderBy(...queueOrder(shuffleEnabled))
    .limit(limit)
    .all();
}

/** How many leads in this list are still callable at some point. */
export function countRemaining(listId: number, cities?: string[] | null): number {
  const { maxAttempts } = getSettings();
  const row = getDb()
    .select({ count: sql<number>`count(*)` })
    .from(leads)
    .where(
      and(
        eq(leads.listId, listId),
        eq(leads.isArchived, false),
        eq(leads.isDnc, false),
        sql`${leads.phonePrimary} IS NOT NULL AND ${leads.phonePrimary} <> ''`,
        notInArray(leads.status, TERMINAL_STATUSES as unknown as string[]),
        sql`${leads.attemptCount} < ${maxAttempts}`,
        cityPredicate(cities),
      )!,
    )
    .get();
  return row?.count ?? 0;
}

/** How many are callable *right now* (retry delays already elapsed). */
export function countReadyNow(
  listId: number,
  nowSeconds = Math.floor(Date.now() / 1000),
  cities?: string[] | null,
): number {
  const { maxAttempts } = getSettings();
  const row = getDb()
    .select({ count: sql<number>`count(*)` })
    .from(leads)
    .where(eligibilityPredicate(listId, maxAttempts, nowSeconds, cities))
    .get();
  return row?.count ?? 0;
}

/** Soonest moment a held-back lead becomes callable again, or null. */
export function nextRetryAvailableAt(
  listId: number,
  nowSeconds = Math.floor(Date.now() / 1000),
  cities?: string[] | null,
): number | null {
  const { maxAttempts } = getSettings();
  const row = getDb()
    .select({ at: sql<number>`min(${leads.nextAttemptAt})` })
    .from(leads)
    .where(
      and(
        eq(leads.listId, listId),
        eq(leads.isArchived, false),
        eq(leads.isDnc, false),
        notInArray(leads.status, TERMINAL_STATUSES as unknown as string[]),
        sql`${leads.attemptCount} < ${maxAttempts}`,
        sql`${leads.nextAttemptAt} > ${nowSeconds}`,
        cityPredicate(cities),
      )!,
    )
    .get();
  return row?.at ?? null;
}

export function isPhoneSuppressed(e164: string | null | undefined): boolean {
  if (!e164) return false;
  const row = getDb()
    .select({ id: suppressionList.id })
    .from(suppressionList)
    .where(eq(suppressionList.phoneNumber, e164))
    .get();
  return Boolean(row);
}

export type DialableCheck =
  | { ok: true; lead: Lead; phone: string }
  | { ok: false; reason: EligibilityResult["reason"] | "not_found"; message: string };

/**
 * Server-side gate that runs immediately before every call.
 *
 * This is deliberately independent of the queue query: even if the browser has
 * a stale lead id, or two tabs race, a suppressed / maxed-out / DNC lead cannot
 * be dialed.
 */
export function assertDialable(
  leadId: number,
  line: "primary" | "secondary" = "primary",
  nowSeconds = Math.floor(Date.now() / 1000),
): DialableCheck {
  const lead = getDb().select().from(leads).where(eq(leads.id, leadId)).get();
  if (!lead) {
    return { ok: false, reason: "not_found", message: "Lead no longer exists" };
  }

  const phone = line === "secondary" ? lead.phoneSecondary : lead.phonePrimary;
  const { maxAttempts } = getSettings();

  /**
   * The alternate number carries its own attempt on top of the primary budget.
   *
   * A lead whose primary has been dialed to exhaustion has `attemptCount` at
   * the limit, so without this the alternate could never be reached — the
   * budget would be spent before the second number was ever tried.
   */
  const budget = line === "secondary" ? maxAttempts + 1 : maxAttempts;

  const result = checkEligibility(
    {
      attemptCount: lead.attemptCount,
      status: lead.status,
      lastOutcome: lead.lastOutcome,
      isDnc: lead.isDnc,
      isArchived: lead.isArchived,
      phoneE164: phone,
      isSuppressed: isPhoneSuppressed(phone),
      // A manual "call now" press should override a pending retry delay; the
      // attempt budget below is what actually protects the lead.
      nextAttemptAt: null,
    },
    budget,
    nowSeconds,
  );

  if (!result.eligible) {
    return { ok: false, reason: result.reason, message: result.message ?? "Lead is not callable" };
  }

  return { ok: true, lead, phone: phone! };
}
