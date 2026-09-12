import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { callAttempts, leadLists, leads } from "@/db/schema";
import {
  countReadyNow,
  countRemaining,
  getNextEligibleLead,
  getQueuePreview,
  nextRetryAvailableAt,
} from "@/lib/dialing/engine";
import { DEFAULT_SETTINGS, updateSettings } from "@/services/settings";

const COMMENTS = ["BUSY", "VM FULL", "RINGS THRU", "na", "vm left", "Margaruite", "appt", "x"];

function build(count: number, commentedShare: number) {
  const db = getDb();
  const now = Math.floor(Date.now() / 1000);
  db.delete(callAttempts).run();
  db.delete(leads).run();
  db.delete(leadLists).run();
  updateSettings({ ...DEFAULT_SETTINGS, shuffleEnabled: false });
  const listId = db
    .insert(leadLists)
    .values({ name: "Perf", createdAt: now, updatedAt: now })
    .returning()
    .get().id;

  const rows = Array.from({ length: count }, (_, i) => ({
    listId,
    fullName: `Lead ${i}`,
    phonePrimary: `+1407${String(5550000 + i)}`,
    phonePrimaryRaw: String(4075550000 + i),
    notes: i % 100 < commentedShare * 100 ? COMMENTS[i % COMMENTS.length] : null,
    status: "new",
    attemptCount: 0,
    createdAt: now,
    updatedAt: now,
  }));
  for (let i = 0; i < rows.length; i += 500) db.insert(leads).values(rows.slice(i, i + 500)).run();
  return listId;
}

/** What the dialer does on every refresh — once a second while a call is up. */
function refresh(listId: number): number {
  const start = performance.now();
  getQueuePreview(listId);
  countReadyNow(listId);
  countRemaining(listId);
  nextRetryAvailableAt(listId);
  getNextEligibleLead({ listId });
  return performance.now() - start;
}

/**
 * The dialer refreshes once a second while a call is up, and the ranking has
 * to read comments to order the queue — so this guards the cost of that read.
 *
 * The bound is deliberately loose. It is here to catch a change that makes the
 * queue read the whole list several times over again, not to measure a
 * machine: the real figures on this fixture are tens of milliseconds.
 */
describe("the cost of a ranked refresh", () => {
  beforeEach(() => {
    updateSettings({ ...DEFAULT_SETTINGS, shuffleEnabled: false });
  });

  it("stays cheap on a list a team has partly worked", () => {
    const listId = build(3000, 0.25);
    refresh(listId);

    expect(refresh(listId)).toBeLessThan(400);
  });

  it("stays cheap when every lead carries a comment", () => {
    const listId = build(3000, 1);
    refresh(listId);

    expect(refresh(listId)).toBeLessThan(400);
  });
});
