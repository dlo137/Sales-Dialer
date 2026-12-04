import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { callAttempts, leadLists, leads } from "@/db/schema";
import { anyActiveAttempt, reapUnreachableAttempts, startCall } from "@/services/calls";
import { DEFAULT_SETTINGS, updateSettings } from "@/services/settings";

/**
 * Stale DIALING attempts must never block a new call.
 *
 * `anyActiveAttempt` refuses a call whenever any attempt is DIALING, so one
 * orphan left by a force-quit used to make every screen answer "Another call is
 * still open" permanently. Only the dialer cleaned up, and only on mount.
 */

const NOW = () => Math.floor(Date.now() / 1000);
let listId: number;
let leadId: number;

/** An attempt that looks like it was left behind by an earlier launch. */
function seedDialingAttempt(startedAt: number) {
  return getDb()
    .insert(callAttempts)
    .values({
      leadId,
      listId,
      attemptNumber: 1,
      provider: "twilio",
      phoneNumber: "+14075551212",
      callState: "DIALING",
      startedAt,
      createdAt: startedAt,
    })
    .returning()
    .get();
}

beforeEach(() => {
  const db = getDb();
  db.delete(callAttempts).run();
  db.delete(leads).run();
  db.delete(leadLists).run();
  updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2 });

  const now = NOW();
  listId = db
    .insert(leadLists)
    .values({ name: "Stale", createdAt: now, updatedAt: now })
    .returning()
    .get().id;
  leadId = db
    .insert(leads)
    .values({
      listId,
      fullName: "Test Lead",
      phonePrimary: "+14075551212",
      phonePrimaryRaw: "4075551212",
      status: "new",
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get().id;
});

describe("reaping unreachable attempts", () => {
  it("closes an attempt left behind by a previous launch", () => {
    // A day ago: certainly not this process.
    seedDialingAttempt(NOW() - 86_400);

    expect(anyActiveAttempt()).not.toBeNull();
    expect(reapUnreachableAttempts()).toBe(1);
    expect(anyActiveAttempt()).toBeNull();
  });

  it("closes one that has outlived any plausible call", () => {
    seedDialingAttempt(NOW() - 5 * 60 * 60);
    expect(reapUnreachableAttempts()).toBe(1);
  });

  it("leaves an attempt from this launch alone", () => {
    // Started now, so it belongs to the running process and may be live.
    seedDialingAttempt(NOW() + 5);

    expect(reapUnreachableAttempts()).toBe(0);
    expect(anyActiveAttempt()).not.toBeNull();
  });

  it("records the ending rather than deleting the attempt", () => {
    const attempt = seedDialingAttempt(NOW() - 86_400);
    reapUnreachableAttempts();

    const row = getDb().select().from(callAttempts).all()[0];
    expect(row.id).toBe(attempt.id);
    expect(row.callState).toBe("ENDED");
    expect(row.endedAt).toBeTypeOf("number");
  });
});

describe("calling with an orphan present", () => {
  it("no longer refuses the call from any screen", async () => {
    seedDialingAttempt(NOW() - 86_400);

    // startCall reaps first, so the orphan does not reach anyActiveAttempt.
    const result = await startCall({ leadId });

    expect(result.ok).toBe(true);
  });

  it("still refuses while a call from this launch is genuinely open", async () => {
    seedDialingAttempt(NOW() + 5);

    const result = await startCall({ leadId });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("already_active");
  });
});
