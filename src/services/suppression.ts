import { desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { leads, suppressionList } from "@/db/schema";
import { parsePhone } from "@/lib/phone";

/**
 * The global Do Not Call list.
 *
 * Suppression is keyed on the E.164 number, not on a lead row, which is what
 * makes it survive re-imports: the same number in next week's spreadsheet is
 * still blocked.
 */

export function listSuppressed() {
  return getDb().select().from(suppressionList).orderBy(desc(suppressionList.createdAt)).all();
}

export function getSuppressedSet(): Set<string> {
  const rows = getDb().select({ phone: suppressionList.phoneNumber }).from(suppressionList).all();
  return new Set(rows.map((r) => r.phone));
}

export type SuppressResult = { ok: true; phone: string } | { ok: false; message: string };

/**
 * Add a number to the suppression list and mark every matching lead as DNC,
 * across all lists — one press means "never call this person again".
 */
export function suppressPhone(rawPhone: string, reason = "Do Not Call"): SuppressResult {
  const parsed = parsePhone(rawPhone);
  if (!parsed.e164) {
    return { ok: false, message: parsed.reason ?? "Not a valid phone number" };
  }

  const db = getDb();
  const now = Math.floor(Date.now() / 1000);

  db.insert(suppressionList)
    .values({ phoneNumber: parsed.e164, reason, createdAt: now })
    .onConflictDoNothing({ target: suppressionList.phoneNumber })
    .run();

  db.update(leads)
    .set({ isDnc: true, status: "dnc", nextAttemptAt: null, updatedAt: now })
    .where(eq(leads.phonePrimary, parsed.e164))
    .run();

  return { ok: true, phone: parsed.e164 };
}

/** Deliberate removal from the suppression list, via Settings. */
export function unsuppressPhone(id: number): boolean {
  const db = getDb();
  const row = db.select().from(suppressionList).where(eq(suppressionList.id, id)).get();
  if (!row) return false;

  db.delete(suppressionList).where(eq(suppressionList.id, id)).run();

  // Leads stay DNC — clearing the block is not the same as re-opening someone
  // who explicitly asked not to be called. They can be un-DNC'd individually.
  return true;
}

export function isSuppressed(e164: string): boolean {
  return Boolean(
    getDb().select({ id: suppressionList.id }).from(suppressionList).where(eq(suppressionList.phoneNumber, e164)).get(),
  );
}

/** Bulk lookup used by the import analyzer. */
export function suppressedAmong(phones: string[]): Set<string> {
  if (phones.length === 0) return new Set();
  const found = new Set<string>();
  // SQLite caps variables per statement, so chunk the IN list.
  for (let i = 0; i < phones.length; i += 500) {
    const chunk = phones.slice(i, i + 500);
    const rows = getDb()
      .select({ phone: suppressionList.phoneNumber })
      .from(suppressionList)
      .where(inArray(suppressionList.phoneNumber, chunk))
      .all();
    for (const row of rows) found.add(row.phone);
  }
  return found;
}
