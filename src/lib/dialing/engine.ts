import { and, asc, eq, inArray, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { leads, suppressionList, type Lead } from "@/db/schema";
import { getSettings } from "@/services/settings";
import { pickupModel } from "./history";
import { explorationPick, type ExplorationPick, type PickupModel, type PickupState } from "./model";
import { TERMINAL_STATUSES } from "./outcomes";
import { rankLead, scoreLead, withExploration, type LeadPriority } from "./priority";
import { checkEligibility, type EligibilityResult } from "./rules";

/**
 * The queue engine.
 *
 * Everything about "who do we call next, and may we call them" lives here. The
 * SQL mirrors the pure rules in ./rules.ts, and `assertDialable` re-checks a
 * lead against those same rules immediately before a call is placed — the
 * browser's idea of the queue is never trusted.
 *
 * Two gates, in order. SQL answers "may this lead be dialed at all" — archived,
 * DNC, suppressed, out of attempts, waiting on a retry. Then ./priority.ts
 * reads the team's comments, which SQL cannot: it drops the leads somebody has
 * closed out (booked, not interested, bad number) and ranks the rest by the
 * estimated chance the next call is picked up (./model.ts, counted from this
 * app's calls by ./history.ts). Every read goes through one of those paths, so
 * the queue, the preview and the counts cannot disagree about who is callable.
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
 * WHERE clause for "the dialer will call this lead, now or on a later retry".
 *
 * Everything about the lead itself, and nothing about the moment: a lead
 * waiting out its retry delay still passes. The list screen sorts on this, so
 * a lead the dialer will never reach cannot sit above one it will.
 */
export function dialablePredicate(maxAttempts: number): SQL {
  const suppressed = getDb()
    .select({ phone: suppressionList.phoneNumber })
    .from(suppressionList);

  return and(
    eq(leads.isArchived, false),
    eq(leads.isDnc, false),
    // A lead with no normalizable number can never be dialed.
    sql`${leads.phonePrimary} IS NOT NULL AND ${leads.phonePrimary} <> ''`,
    notInArray(leads.status, TERMINAL_STATUSES as unknown as string[]),
    sql`${leads.attemptCount} < ${maxAttempts}`,
    notInArray(leads.phonePrimary, suppressed),
  )!;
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
  return and(
    eq(leads.listId, listId),
    dialablePredicate(maxAttempts),
    or(isNull(leads.nextAttemptAt), sql`${leads.nextAttemptAt} <= ${nowSeconds}`),
    cityPredicate(cities),
  )!;
}

/**
 * A stable pseudo-random key per lead, for shuffle mode.
 *
 * Seeded by the model's call clock, so the shuffled order holds still while a
 * lead is on screen — the preview and the lead dialed agree — and changes after
 * every call. The same arithmetic runs in SQL for the bounded reads and here
 * for the final sort, so both put ties in the same order.
 */
const SHUFFLE_MODULUS = 4294967291;

/**
 * A multiplier per seed. Adding the seed instead would shift every key by the
 * same amount and keep their order; a different multiplier modulo a prime
 * gives a different order, and consecutive seeds land far apart. Kept below
 * the modulus so `id × multiplier` stays exact in both JavaScript and SQLite
 * for any realistic id.
 */
function shuffleMultiplier(seed: number): number {
  const m = ((seed + 1) * 2654435761) % SHUFFLE_MODULUS;
  return m === 0 ? 1 : m;
}

function shuffleKey(id: number, seed: number): number {
  return (id * shuffleMultiplier(seed)) % SHUFFLE_MODULUS;
}

/**
 * Base order the ranking builds on, which produces the pass-based behaviour:
 *
 *   John #1, Sarah #1, Mike #1, ... then John #2, Sarah #2, Mike #2
 *
 * Sorting by attempt_count first drains every first attempt before any second
 * attempt starts; `next_attempt_at` then keeps a retry from jumping the queue.
 * The estimate reorders leads *within* a pass — see `rankedRefs`. With shuffle
 * on, leads the estimate cannot tell apart come in shuffled order instead.
 */
function queueOrder(shuffleSeed: number | null) {
  if (shuffleSeed !== null) {
    return [
      asc(leads.attemptCount),
      asc(sql`((${leads.id} * ${shuffleMultiplier(shuffleSeed)}) % ${SHUFFLE_MODULUS})`),
    ];
  }
  return [asc(leads.attemptCount), asc(sql`COALESCE(${leads.nextAttemptAt}, 0)`), asc(leads.id)];
}

/** Just enough of a lead to put it through the comment gate and rank it. */
export const RANKING_COLUMNS = {
  id: leads.id,
  notes: leads.notes,
  coworkerNotes: leads.coworkerNotes,
  lastOutcome: leads.lastOutcome,
  attemptCount: leads.attemptCount,
  nextAttemptAt: leads.nextAttemptAt,
};

/**
 * Whether a lead carries any comment at all.
 *
 * Only a comment can exclude a lead, so a count never has to read the
 * uncommented rows — SQLite counts them where they are, and only the commented
 * ones come back. On a list a team has partly worked, that is most of the rows
 * never leaving the database.
 */
const HAS_COMMENTS = sql`(COALESCE(${leads.notes}, '') <> '' OR COALESCE(${leads.coworkerNotes}, '') <> '')`;
const NO_COMMENTS = sql`(COALESCE(${leads.notes}, '') = '' AND COALESCE(${leads.coworkerNotes}, '') = '')`;

/**
 * Leads the estimate knows nothing about: no comment, and no outcome of ours.
 *
 * Every one of them gets the same estimate, so a top-of-queue read only needs
 * the first few of them in `queueOrder`. It used to take every uncommented lead
 * as alike, which was wrong once our own last outcome moved the score: in a
 * later pass the dialer could offer a lead whose last call hit voicemail ahead
 * of one that was busy only because its id was lower.
 */
export const PLAIN = sql`(${NO_COMMENTS} AND ${leads.lastOutcome} IS NULL)`;
export const HAS_EVIDENCE = sql`(${HAS_COMMENTS} OR ${leads.lastOutcome} IS NOT NULL)`;

export type RankedLead = { lead: Lead; priority: LeadPriority };

/** A place in the queue, before the lead itself has been fetched. */
type RankedRef = {
  id: number;
  attemptCount: number;
  /** Estimated pickup chance the queue orders on. */
  rate: number;
  state: PickupState;
  /** Kept so a retry that came due earlier still goes first. */
  readyAt: number;
  /** Set when exploration moved this lead to the front. */
  exploration?: ExplorationPick;
};

/**
 * Put the next pick at the front of the queue.
 *
 * The estimate picks the best-looking group; exploration sometimes picks
 * another group on offer in the same pass, in proportion to the chance that
 * group is really better (./model.ts). Only the head moves — the rest of the
 * queue stays in estimate order, and no pass is skipped.
 */
function applyExploration(refs: RankedRef[], model: PickupModel): RankedRef[] {
  if (refs.length < 2) return refs;

  const pass = refs[0].attemptCount;
  const states = [...new Set(refs.filter((ref) => ref.attemptCount === pass).map((ref) => ref.state))];
  if (states.length < 2) return refs;

  const pick = explorationPick(model, states);
  if (!pick || pick.chosen === refs[0].state) return refs;

  const index = refs.findIndex((ref) => ref.attemptCount === pass && ref.state === pick.chosen);
  if (index <= 0) return refs;

  const moved = { ...refs[index], exploration: pick };
  return [moved, ...refs.slice(0, index), ...refs.slice(index + 1)];
}

/**
 * The queue as a ranked list of ids, best chance of a pickup first.
 *
 * Ranking reads only the few columns it needs, and whole leads are fetched
 * afterwards for the handful actually being shown. The dialer re-reads this
 * every second while a call is up, and hauling every column of every callable
 * lead that often is the difference between a queue that keeps up and one that
 * stutters.
 *
 * Attempt passes stay the outer key. The queue's standing promise is that
 * every first attempt happens before any second, so the estimate sorts leads
 * within a pass rather than across passes.
 *
 * Comment-excluded leads are dropped here, so nothing downstream can hand one
 * back.
 */
function rankedRefs(
  {
    listId,
    nowSeconds = Math.floor(Date.now() / 1000),
    cities,
    skipLeadIds,
  }: QueueOptions,
  model: PickupModel,
  /** Only the top of the queue is needed — see the bounded reads below. */
  limit?: number,
): RankedRef[] {
  const { shuffleEnabled, explorationEnabled, maxAttempts } = getSettings();
  const db = getDb();
  const base = eligibilityPredicate(listId, maxAttempts, nowSeconds, cities);
  const seed = shuffleEnabled ? model.clock : null;

  // Skipped leads come out of the running order entirely. Holding back only
  // the lead on screen made the queue alternate between two people forever:
  // skip A and B is next, skip B and A is next again.
  const skipped = skipLeadIds?.length ? notInArray(leads.id, skipLeadIds) : undefined;

  const read = (where: SQL, rows?: number) => {
    const query = db.select(RANKING_COLUMNS).from(leads).where(where).orderBy(...queueOrder(seed));
    return rows === undefined ? query.all() : query.limit(rows).all();
  };

  /**
   * Asking for the top of the queue does not need every lead read.
   *
   * Leads with no comment and no outcome of ours all get the same estimate, so
   * only the first `limit` of them can reach the top, and `queueOrder` already
   * has them in final order. Everything else is read in full, and there are
   * far fewer of those.
   */
  const candidates =
    limit === undefined
      ? read(and(base, skipped)!)
      : [...read(and(base, skipped, HAS_EVIDENCE)!), ...read(and(base, skipped, PLAIN)!, limit)];

  const refs: RankedRef[] = [];
  for (const row of candidates) {
    const { rate, state, excluded } = rankLead(row, model);
    if (excluded) continue;
    refs.push({
      id: row.id,
      attemptCount: row.attemptCount,
      rate,
      state,
      readyAt: row.nextAttemptAt ?? 0,
    });
  }

  refs.sort((a, b) => {
    if (a.attemptCount !== b.attemptCount) return a.attemptCount - b.attemptCount;
    if (a.rate !== b.rate) return b.rate - a.rate;
    // Bounded reads arrive in two batches, so `queueOrder`'s remaining keys
    // are applied here rather than relied on from the query.
    if (seed !== null) return shuffleKey(a.id, seed) - shuffleKey(b.id, seed);
    if (a.readyAt !== b.readyAt) return a.readyAt - b.readyAt;
    return a.id - b.id;
  });

  return explorationEnabled ? applyExploration(refs, model) : refs;
}

/** The leads behind a set of ids, keyed by id — one query, any order. */
function leadsById(ids: number[]): Map<number, Lead> {
  const rows = getDb().select().from(leads).where(inArray(leads.id, ids)).all();
  return new Map(rows.map((lead) => [lead.id, lead]));
}

/** Turn ranked ids into leads, keeping the ranked order. */
function hydrate(refs: RankedRef[], model: PickupModel): RankedLead[] {
  if (refs.length === 0) return [];

  const rows = leadsById(refs.map((ref) => ref.id));
  const ranked: RankedLead[] = [];

  for (const ref of refs) {
    const lead = rows.get(ref.id);
    // A lead deleted between the two reads simply is not in the queue.
    if (!lead) continue;
    const priority = scoreLead(lead, model);
    ranked.push({ lead, priority: ref.exploration ? withExploration(priority, ref.exploration, model) : priority });
  }

  return ranked;
}

/**
 * Count the leads matching a predicate that the comment gate also lets through.
 *
 * A plain `count(*)` cannot answer this — whether a lead is excluded depends
 * on reading its comments — so the rows are read, but only the columns the
 * ranking needs. The dialer refreshes these counts once a second while a call
 * is up, which is why they do not haul whole leads.
 */
function countDialable(where: SQL): number {
  const db = getDb();

  const uncommented = db
    .select({ count: sql<number>`count(*)` })
    .from(leads)
    .where(and(where, NO_COMMENTS)!)
    .get();

  const commented = db
    .select(RANKING_COLUMNS)
    .from(leads)
    .where(and(where, HAS_COMMENTS)!)
    .all();

  return (uncommented?.count ?? 0) + commented.filter((row) => !rankLead(row).excluded).length;
}

/**
 * The whole callable queue for a list, ranked.
 *
 * The one read every other queue function is built on, so "who is next",
 * "what is coming up" and "how many are ready" always answer the same
 * question.
 */
export function rankedQueue(options: QueueOptions, limit?: number): RankedLead[] {
  const model = pickupModel();
  const refs = rankedRefs(options, model, limit);
  return hydrate(limit === undefined ? refs : refs.slice(0, limit), model);
}

/** The next lead to dial, or null when the list is finished for now. */
export function getNextEligibleLead(options: QueueOptions): Lead | null {
  // Two, not one: the lead being held back may well be the top of the queue.
  const refs = rankedRefs(options, pickupModel(), options.excludeLeadId ? 2 : 1);
  if (refs.length === 0) return null;

  // Holding a lead back is only a tie-breaker: if they are the only one left,
  // they are still callable (the retry delay already spaced the attempts out).
  //
  // Skips are not a tie-breaker and are already gone from the ranked queue.
  // Dropping them here would hand back someone already passed over, and would
  // also hide the "everyone has been skipped" case that starts the next pass.
  const { excludeLeadId } = options;
  const ref = excludeLeadId
    ? (refs.find((candidate) => candidate.id !== excludeLeadId) ?? refs[0])
    : refs[0];

  return leadsById([ref.id]).get(ref.id) ?? null;
}

/** Up-next preview for the dialer, in the order the dialer will call them. */
export function getQueuePreview(
  listId: number,
  limit = 12,
  nowSeconds = Math.floor(Date.now() / 1000),
  cities?: string[] | null,
): Lead[] {
  return rankedQueue({ listId, nowSeconds, cities }, limit).map((entry) => entry.lead);
}

/**
 * How many leads in this list are still callable at some point.
 *
 * Counted through the comment gate, like the queue itself: a list whose
 * remaining leads are all booked or closed out has none remaining, and saying
 * otherwise sends the user looking for leads the dialer will never offer.
 */
export function countRemaining(listId: number, cities?: string[] | null): number {
  const { maxAttempts } = getSettings();
  return countDialable(
    and(
      eq(leads.listId, listId),
      eq(leads.isArchived, false),
      eq(leads.isDnc, false),
      sql`${leads.phonePrimary} IS NOT NULL AND ${leads.phonePrimary} <> ''`,
      notInArray(leads.status, TERMINAL_STATUSES as unknown as string[]),
      sql`${leads.attemptCount} < ${maxAttempts}`,
      cityPredicate(cities),
    )!,
  );
}

/** How many are callable *right now* (retry delays already elapsed). */
export function countReadyNow(
  listId: number,
  nowSeconds = Math.floor(Date.now() / 1000),
  cities?: string[] | null,
): number {
  const { maxAttempts } = getSettings();
  return countDialable(eligibilityPredicate(listId, maxAttempts, nowSeconds, cities));
}

/** Soonest moment a held-back lead becomes callable again, or null. */
export function nextRetryAvailableAt(
  listId: number,
  nowSeconds = Math.floor(Date.now() / 1000),
  cities?: string[] | null,
): number | null {
  const { maxAttempts } = getSettings();
  const db = getDb();
  const waiting = and(
    eq(leads.listId, listId),
    eq(leads.isArchived, false),
    eq(leads.isDnc, false),
    notInArray(leads.status, TERMINAL_STATUSES as unknown as string[]),
    sql`${leads.attemptCount} < ${maxAttempts}`,
    sql`${leads.nextAttemptAt} > ${nowSeconds}`,
    cityPredicate(cities),
  )!;

  // An uncommented lead can never be excluded, so SQL can take the minimum
  // over all of them at once.
  const plain = db
    .select({ at: sql<number | null>`min(${leads.nextAttemptAt})` })
    .from(leads)
    .where(and(waiting, NO_COMMENTS)!)
    .get();

  let soonest = plain?.at ?? null;

  // The commented ones have to be read, so that an excluded lead cannot set
  // the time the dialer sits waiting for.
  for (const row of db.select(RANKING_COLUMNS).from(leads).where(and(waiting, HAS_COMMENTS)!).all()) {
    if (row.nextAttemptAt === null) continue;
    if (rankLead(row).excluded) continue;
    if (soonest === null || row.nextAttemptAt < soonest) soonest = row.nextAttemptAt;
  }

  return soonest;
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
  // A lead a colleague has closed out is refused here too, not only left out
  // of the queue. "Exclude completely" has to hold for a call placed by hand
  // from the lead screen, which never goes near the queue.
  const { excluded } = rankLead(lead);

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
      commentExclusion: excluded ? { label: excluded.label, note: excluded.note } : null,
    },
    budget,
    nowSeconds,
  );

  if (!result.eligible) {
    return { ok: false, reason: result.reason, message: result.message ?? "Lead is not callable" };
  }

  return { ok: true, lead, phone: phone! };
}
