import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { callAttempts, dialingSessions, leadLists, leads } from "@/db/schema";
import {
  moveToNextLead,
  sessionSkipped,
  skipLead,
  startOrResumeSession,
} from "@/services/sessions";
import { DEFAULT_SETTINGS, updateSettings } from "@/services/settings";

/**
 * Skipping walks down the list.
 *
 * Holding back only the lead on screen made the queue alternate between the
 * same two people forever: skip A and B comes up, skip B and A comes back.
 */

const NOW = () => Math.floor(Date.now() / 1000);
let listId: number;
let sessionId: number;

function seed(name: string, tail: string) {
  const now = NOW();
  return getDb()
    .insert(leads)
    .values({
      listId,
      fullName: name,
      phonePrimary: `+1407555${tail}`,
      phonePrimaryRaw: `407555${tail}`,
      status: "new",
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
}

beforeEach(() => {
  const db = getDb();
  db.delete(callAttempts).run();
  db.delete(dialingSessions).run();
  db.delete(leads).run();
  db.delete(leadLists).run();
  updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2, shuffleEnabled: false });

  const now = NOW();
  listId = db
    .insert(leadLists)
    .values({ name: "Skip", createdAt: now, updatedAt: now })
    .returning()
    .get().id;

  seed("Ana", "0001");
  seed("Bob", "0002");
  seed("Cy", "0003");
  seed("Dee", "0004");

  sessionId = startOrResumeSession(listId).id;
});

/** Skip whoever is on screen, and report who comes up next. */
function skipCurrent(): string | null {
  const current = moveToNextLead(sessionId, false);
  if (!current) return null;
  skipLead(sessionId, current.id);
  return moveToNextLead(sessionId, true)?.fullName ?? null;
}

describe("skipping through a list", () => {
  it("moves down the list instead of bouncing between two leads", () => {
    const seen = [moveToNextLead(sessionId, false)?.fullName];
    for (let i = 0; i < 3; i++) seen.push(skipCurrent());

    expect(seen).toEqual(["Ana", "Bob", "Cy", "Dee"]);
  });

  it("never offers the same lead twice within a pass", () => {
    const seen: (string | null)[] = [moveToNextLead(sessionId, false)?.fullName ?? null];
    for (let i = 0; i < 3; i++) seen.push(skipCurrent());

    expect(new Set(seen).size).toBe(seen.length);
  });

  it("remembers the whole skipped set, not just the last one", () => {
    moveToNextLead(sessionId, false);
    skipCurrent();
    skipCurrent();

    const session = getDb().select().from(dialingSessions).all()[0];
    expect(sessionSkipped(session)).toHaveLength(2);
  });

  it("starts a fresh pass once everyone has been skipped", () => {
    moveToNextLead(sessionId, false);
    for (let i = 0; i < 4; i++) skipCurrent();

    // Everything was passed over, so the set clears and the list comes round
    // again rather than the session claiming to be finished.
    const next = moveToNextLead(sessionId, true);
    expect(next).not.toBeNull();

    const session = getDb().select().from(dialingSessions).all()[0];
    expect(sessionSkipped(session)).toEqual([]);
  });

  it("keeps the skip list on the session, so it survives leaving the screen", () => {
    moveToNextLead(sessionId, false);
    skipCurrent();

    const resumed = startOrResumeSession(listId);
    expect(resumed.id).toBe(sessionId);
    expect(sessionSkipped(resumed)).toHaveLength(1);
  });
});
