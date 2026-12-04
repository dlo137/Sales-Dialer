import { ne } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { callAttempts, dialingSessions, leadLists, leads } from "@/db/schema";
import {
  moveToNextLead,
  nextUnvisitedLead,
  setCurrentLead,
  skipLead,
  startOrResumeSession,
} from "@/services/sessions";
import { DEFAULT_SETTINGS, updateSettings } from "@/services/settings";

/**
 * The dialer's forward arrow.
 *
 * Stepping is browsing, not progress: nothing is dialed and nothing is
 * skipped, so the only thing stopping the queue from handing back the lead
 * just stepped off is the trail the screen passes in.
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
    .values({ name: "Stepping", createdAt: now, updatedAt: now })
    .returning()
    .get().id;

  seed("Ana", "0001");
  seed("Bob", "0002");
  seed("Cy", "0003");

  sessionId = startOrResumeSession(listId).id;
});

/** Walk forward the way the arrow does: land on a lead, then carry the trail. */
function stepForward(times: number): (string | null)[] {
  const first = moveToNextLead(sessionId, false);
  const trail = first ? [first.id] : [];
  const seen: (string | null)[] = [first?.fullName ?? null];

  for (let i = 0; i < times; i++) {
    const next = nextUnvisitedLead(sessionId, trail);
    seen.push(next?.fullName ?? null);
    if (!next) break;
    trail.push(next.id);
    setCurrentLead(sessionId, next.id);
  }

  return seen;
}

describe("stepping forward through leads", () => {
  it("walks down the queue instead of bouncing between two leads", () => {
    expect(stepForward(2)).toEqual(["Ana", "Bob", "Cy"]);
  });

  it("counts nothing — no attempt, no skip, no completed lead", () => {
    stepForward(2);

    const session = getDb().select().from(dialingSessions).all()[0];
    expect(session.skippedLeadIds).toBeNull();
    expect(getDb().select().from(callAttempts).all()).toHaveLength(0);
    expect(getDb().select().from(leads).all().every((l) => l.attemptCount === 0)).toBe(true);
  });

  it("has nowhere to go once the trail covers the list", () => {
    // Three leads, all on the trail: the fourth press has nowhere to go rather
    // than wrapping round to the top of the list.
    expect(stepForward(3)).toEqual(["Ana", "Bob", "Cy", null]);
  });

  it("never offers a lead that has already been seen", () => {
    const ana = moveToNextLead(sessionId, false)!;
    const bob = nextUnvisitedLead(sessionId, [ana.id])!;
    setCurrentLead(sessionId, bob.id);

    // Ana is behind the user, and going back to her is the back arrow's job —
    // handing her back here would make forward walk in circles.
    expect(nextUnvisitedLead(sessionId, [ana.id, bob.id])?.fullName).toBe("Cy");
  });

  it("never offers the lead already on screen", () => {
    const current = moveToNextLead(sessionId, false)!;

    // An empty trail still holds back the current lead, so a one-lead list has
    // nowhere forward to go.
    getDb().delete(leads).where(ne(leads.id, current.id)).run();
    expect(nextUnvisitedLead(sessionId, [])).toBeNull();
  });

  it("stays out of leads the session has skipped", () => {
    const ana = moveToNextLead(sessionId, false)!;
    skipLead(sessionId, ana.id);
    const bob = moveToNextLead(sessionId, true)!;

    // Ana was passed over on purpose, so forward from Bob goes on to Cy.
    expect(nextUnvisitedLead(sessionId, [bob.id])?.fullName).toBe("Cy");
  });
});
