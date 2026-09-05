import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { callAttempts, leadLists, leads } from "@/db/schema";
import { activeCallSnapshot, recordDisposition, startCall } from "@/services/calls";
import { DEFAULT_SETTINGS, updateSettings } from "@/services/settings";

/**
 * What the floating call indicator reads.
 *
 * It has to survive the dialer unmounting, so it derives from the attempt row
 * rather than any screen's state.
 */

const NOW = () => Math.floor(Date.now() / 1000);
let listId: number;
let leadId: number;

beforeEach(() => {
  const db = getDb();
  db.delete(callAttempts).run();
  db.delete(leads).run();
  db.delete(leadLists).run();
  updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2 });

  const now = NOW();
  listId = db.insert(leadLists).values({ name: "F", createdAt: now, updatedAt: now }).returning().get().id;
  leadId = db
    .insert(leads)
    .values({
      listId,
      fullName: "Ana Diaz",
      phonePrimary: "+14075550001",
      phonePrimaryRaw: "4075550001",
      phoneSecondary: "+14075559999",
      phoneSecondaryRaw: "4075559999",
      status: "new",
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get().id;
});

describe("activeCallSnapshot", () => {
  it("reports nothing when no call is open", () => {
    expect(activeCallSnapshot()).toBeNull();
  });

  it("describes the call in progress", async () => {
    const started = await startCall({ leadId, sessionId: 42 });
    expect(started.ok).toBe(true);

    const snapshot = activeCallSnapshot();
    expect(snapshot).toMatchObject({ leadId, sessionId: 42, name: "Ana Diaz" });
    expect(snapshot?.phoneDisplay).toContain("407");
    expect(snapshot?.startedAt).toBeTypeOf("number");
  });

  it("shows the number actually dialed, not always the main one", async () => {
    await startCall({ leadId, line: "secondary" });

    // The alternate was dialed, so that is the number to show.
    expect(activeCallSnapshot()?.phoneDisplay).toContain("9999");
  });

  it("clears once the outcome is recorded", async () => {
    const started = await startCall({ leadId });
    if (!started.ok) throw new Error("no call");

    expect(activeCallSnapshot()).not.toBeNull();
    recordDisposition({ attemptId: started.attempt.id, outcome: "no_answer" });
    expect(activeCallSnapshot()).toBeNull();
  });

  it("survives with no session, so a call from a lead screen still shows", async () => {
    await startCall({ leadId });

    const snapshot = activeCallSnapshot();
    expect(snapshot?.sessionId).toBeNull();
    expect(snapshot?.leadId).toBe(leadId);
  });
});
