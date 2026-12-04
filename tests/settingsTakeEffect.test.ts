import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Linking, NativeModules } from "react-native";
import { pretendExpoGo, pretendNativeBuild } from "./helpers/expoConstantsStub";
import { getDb } from "@/db";
import { callAttempts, dialingSessions, leadLists, leads } from "@/db/schema";
import {
  countReadyNow,
  getNextEligibleLead,
  nextRetryAvailableAt,
  rankedQueue,
} from "@/lib/dialing/engine";
import { parsePhone } from "@/lib/phone";
import { recordDisposition, startCall } from "@/services/calls";
import { startOrResumeSession } from "@/services/sessions";
import {
  DEFAULT_SETTINGS,
  delayForMode,
  getSettings,
  initSettings,
  updateSettings,
} from "@/services/settings";

/**
 * Every setting, checked against the behaviour it claims to change.
 *
 * A setting that saves but changes nothing is worse than no setting: the
 * screen says the app is doing one thing while it does another. These tests
 * move each one off its default and look for the difference where the user
 * would look for it.
 */

const NOW = () => Math.floor(Date.now() / 1000);
let listId: number;
let tail = 0;

function seed(fields: Record<string, unknown> = {}) {
  const now = NOW();
  tail += 1;
  return getDb()
    .insert(leads)
    .values({
      listId,
      fullName: `Lead ${tail}`,
      phonePrimary: `+1407555${String(2000 + tail)}`,
      phonePrimaryRaw: `407555${String(2000 + tail)}`,
      status: "new",
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
      ...fields,
    })
    .returning()
    .get();
}

/**
 * A finished call on another list: moves the pickup model's call clock on
 * without touching this list's leads or the counts.
 */
function finishCallElsewhere() {
  const now = NOW();
  const other = getDb().insert(leadLists).values({ name: "elsewhere", createdAt: now, updatedAt: now }).returning().get();
  const lead = getDb()
    .insert(leads)
    .values({ listId: other.id, fullName: "elsewhere", phonePrimary: "+14075559998", status: "attempted", createdAt: now, updatedAt: now })
    .returning()
    .get();
  getDb()
    .insert(callAttempts)
    .values({ leadId: lead.id, listId: other.id, attemptNumber: 1, phoneNumber: "+14075559998", callState: "ENDED", createdAt: now })
    .run();
}

/** The lead as it stands now, after a disposition has been written. */
function reread(id: number) {
  const row = getDb().select().from(leads).where(eq(leads.id, id)).get();
  if (!row) throw new Error(`lead ${id} vanished`);
  return row;
}

beforeEach(() => {
  const db = getDb();
  db.delete(callAttempts).run();
  db.delete(dialingSessions).run();
  db.delete(leads).run();
  db.delete(leadLists).run();
  updateSettings({ ...DEFAULT_SETTINGS, maxAttempts: 2 });
  tail = 0;

  const now = NOW();
  listId = db
    .insert(leadLists)
    .values({ name: "Settings", createdAt: now, updatedAt: now })
    .returning()
    .get().id;
});

describe("maximum attempts", () => {
  it("decides when a lead leaves the queue", () => {
    seed({ attemptCount: 2, status: "attempted", lastOutcome: "no_answer" });

    // Spent at the default of two.
    expect(countReadyNow(listId)).toBe(0);

    updateSettings({ maxAttempts: 3 });
    expect(countReadyNow(listId)).toBe(1);

    updateSettings({ maxAttempts: 2 });
    expect(countReadyNow(listId)).toBe(0);
  });

  it("decides when a no-answer stops coming back round", async () => {
    updateSettings({ maxAttempts: 3 });
    const lead = seed();
    const sessionId = startOrResumeSession(listId).id;

    const started = await startCall({ leadId: lead.id, sessionId });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    recordDisposition({ attemptId: started.attempt.id, outcome: "no_answer" });

    // Two more attempts left under the raised limit, so the lead is held for a
    // retry rather than parked at max_attempts.
    const after = reread(lead.id);
    expect(after.status).toBe("attempted");
    expect(after.nextAttemptAt).not.toBeNull();
  });
});

describe("the gap before a lead is dialed again", () => {
  /**
   * There is no waiting period, by decision.
   *
   * A lead is worked to exhaustion — kept on screen while either of its
   * numbers has an attempt left — so the next attempt is due immediately, and
   * the between-call countdowns below are what actually space the calls out.
   * The "Retry delay" setting used to claim otherwise while changing nothing,
   * and has been removed rather than left to mislead.
   */
  it("puts a lead with attempts left straight back in the queue", async () => {
    const lead = seed();
    const sessionId = startOrResumeSession(listId).id;

    const started = await startCall({ leadId: lead.id, sessionId });
    if (!started.ok) throw new Error("call did not start");
    const before = NOW();
    recordDisposition({ attemptId: started.attempt.id, outcome: "no_answer" });

    const after = reread(lead.id);
    expect(after.nextAttemptAt).toBeGreaterThanOrEqual(before);
    expect(after.nextAttemptAt).toBeLessThanOrEqual(before + 2);
    expect(countReadyNow(listId)).toBe(1);
  });

  it("leaves nothing waiting once a lead is spent", async () => {
    const lead = seed();
    const sessionId = startOrResumeSession(listId).id;

    // Both attempts for real: the budget is counted from the attempt rows, not
    // from the counter on the lead.
    for (let i = 0; i < 2; i += 1) {
      const started = await startCall({ leadId: lead.id, sessionId });
      if (!started.ok) throw new Error(`call ${i + 1} did not start`);
      recordDisposition({ attemptId: started.attempt.id, outcome: "no_answer" });
    }

    const after = reread(lead.id);
    expect(after.nextAttemptAt).toBeNull();
    expect(after.status).toBe("max_attempts");
    expect(countReadyNow(listId)).toBe(0);
  });

  it("still honours a future retry time written by an older build", () => {
    // The column outlives the setting, and the queue keeps respecting it.
    seed({ nextAttemptAt: NOW() + 3600 });

    expect(countReadyNow(listId)).toBe(0);
    expect(nextRetryAvailableAt(listId)).toBeGreaterThan(NOW());
  });
});

describe("the between-call countdowns", () => {
  it("hands the dialer the delay between calls in fast mode, and none in manual", () => {
    const config = { ...DEFAULT_SETTINGS, betweenCallDelay: 7 };

    expect(delayForMode(config, "fast")).toBe(7);
    // A session left in the retired continuous mode counts down like fast.
    expect(delayForMode(config, "continuous")).toBe(7);
    expect(delayForMode(config, "manual")).toBe(0);
  });

  it("follows the settings rather than a fixed number", () => {
    const config = { ...DEFAULT_SETTINGS, betweenCallDelay: 0 };

    // Zero is a real answer — dial the next lead immediately.
    expect(delayForMode(config, "fast")).toBe(0);
  });
});

describe("ring duration", () => {
  it("keeps the ring between 1 and 45 seconds", () => {
    expect(updateSettings({ ringDuration: 12 }).ringDuration).toBe(12);
    expect(updateSettings({ ringDuration: 0 }).ringDuration).toBe(1);
    expect(updateSettings({ ringDuration: 90 }).ringDuration).toBe(45);
    expect(getSettings().ringDuration).toBe(45);
  });
});

describe("ringback sound", () => {
  it("keeps any tone on the menu, and falls back to the ring otherwise", () => {
    expect(updateSettings({ ringbackSound: "marimba" }).ringbackSound).toBe("marimba");
    expect(updateSettings({ ringbackSound: "uk_ring" }).ringbackSound).toBe("uk_ring");
    expect(updateSettings({ ringbackSound: "rap" }).ringbackSound).toBe("ring");
    expect(updateSettings({ ringbackSound: "nope" } as never).ringbackSound).toBe("ring");
  });
});

describe("speaker by default", () => {
  it("starts off, and stays on once switched on", () => {
    expect(getSettings().speakerByDefault).toBe(false);
    updateSettings({ speakerByDefault: true });
    expect(getSettings().speakerByDefault).toBe(true);
  });
});

describe("dialing mode", () => {
  it("starts a new session in the mode that is set", () => {
    updateSettings({ dialingMode: "fast" });
    expect(startOrResumeSession(listId).dialingMode).toBe("fast");
  });

  it("reaches a session that was already open", () => {
    const first = startOrResumeSession(listId);
    expect(first.dialingMode).toBe(DEFAULT_SETTINGS.dialingMode);

    updateSettings({ dialingMode: "manual" });
    const resumed = startOrResumeSession(listId);

    // The same session, now in the mode the user just chose. A session outlives
    // the screen and nothing in the dialer changes its mode, so a setting that
    // could not reach a resumed session would never apply at all.
    expect(resumed.id).toBe(first.id);
    expect(resumed.dialingMode).toBe("manual");
  });

  it("turns a saved continuous choice into fast", () => {
    updateSettings({ dialingMode: "continuous" } as never);
    expect(getSettings().dialingMode).toBe("fast");
  });

  it("still lets a caller ask for a specific mode", () => {
    updateSettings({ dialingMode: "fast" });
    expect(startOrResumeSession(listId, "manual").dialingMode).toBe("manual");
  });
});

describe("shuffle mode", () => {
  /** Ten equally-ranked leads, so only the tie-break decides the order. */
  function seedTen() {
    for (let i = 0; i < 10; i += 1) seed();
    return rankedQueue({ listId }).map((entry) => entry.lead.id);
  }

  it("keeps a settled order when it is off", () => {
    seedTen();

    const runs = Array.from({ length: 5 }, () =>
      rankedQueue({ listId }).map((entry) => entry.lead.id),
    );

    // Same answer every time, so the dialer and the preview agree.
    expect(new Set(runs.map((run) => run.join(","))).size).toBe(1);
  });

  it("varies the order of equally-ranked leads from one call to the next when it is on", () => {
    seedTen();
    updateSettings({ shuffleEnabled: true });

    const orders = new Set<string>();
    for (let call = 0; call < 20; call += 1) {
      const order = rankedQueue({ listId }).map((entry) => entry.lead.id).join(",");
      // Holds still while a lead is on screen, so the preview and the dial agree.
      expect(rankedQueue({ listId }).map((entry) => entry.lead.id).join(",")).toBe(order);
      orders.add(order);
      finishCallElsewhere();
    }

    // Twenty calls over ten leads landing on one order would take a miracle.
    expect(orders.size).toBeGreaterThan(1);
  });

  it("never lets the shuffle reorder the ranking itself", () => {
    const full = seed({ notes: "VM FULL" });
    seed({ notes: "BUSY" });
    const left = seed({ notes: "vm left" });
    updateSettings({ shuffleEnabled: true, explorationEnabled: false });

    const picked = new Set<number>();
    for (let call = 0; call < 10; call += 1) {
      // Shuffle breaks ties between the two voicemail leads; it never puts the
      // busy lead, which the estimate ranks last, in front of them.
      const id = getNextEligibleLead({ listId })!.id;
      expect([full.id, left.id]).toContain(id);
      picked.add(id);
      finishCallElsewhere();
    }
    expect(picked.size).toBe(2);
  });
});

describe("exploration", () => {
  it("sometimes calls a group the estimate is less sure of when it is on, never when it is off", () => {
    const noAnswer = seed({ notes: "na" });
    const mailbox = seed({ notes: "vm left" });

    const heads = (explorationEnabled: boolean) => {
      updateSettings({ explorationEnabled });
      const ids: number[] = [];
      for (let call = 0; call < 40; call += 1) {
        ids.push(getNextEligibleLead({ listId })!.id);
        finishCallElsewhere();
      }
      return ids;
    };

    const on = heads(true);
    expect(on).toContain(noAnswer.id);
    // Mostly still the better group.
    expect(on.filter((id) => id === mailbox.id).length).toBeGreaterThan(on.length / 2);

    expect(new Set(heads(false))).toEqual(new Set([mailbox.id]));
  });
});

describe("phone region", () => {
  it("decides how a local number is read", () => {
    updateSettings({ phoneRegion: "GB" });
    initSettings();

    // A UK mobile written without a country code.
    const uk = seedNumber("07400 123456");
    expect(uk).toBe("+447400123456");

    updateSettings({ phoneRegion: "US" });
    initSettings();
    expect(seedNumber("(407) 555-0134")).toBe("+14075550134");
  });

  it("survives a restart, so imports read the same way next time", () => {
    updateSettings({ phoneRegion: "GB" });

    // What the app does on launch.
    expect(initSettings().phoneRegion).toBe("GB");
    expect(getSettings().phoneRegion).toBe("GB");
  });
});

/**
 * Normalize through the same path an import takes.
 *
 * `parsePhone` reads the region `initSettings` set, so a plain import is
 * enough — the region is module state, not a parameter.
 */
function seedNumber(raw: string): string | null {
  return parsePhone(raw).e164;
}

describe("placing calls with the phone's own dialer", () => {
  /**
   * The setting is the only reason the hand-off happens here.
   *
   * This pretends to be a native build with the Twilio module linked, so a
   * setting that failed to take effect would route to Twilio and the call
   * would fail on its preflight rather than quietly pass.
   */
  beforeEach(() => {
    pretendNativeBuild();
    NativeModules.TwilioVoiceReactNative = { connect: () => undefined };
  });

  afterEach(() => {
    delete NativeModules.TwilioVoiceReactNative;
    pretendExpoGo();
    vi.restoreAllMocks();
  });

  it("opens the number in the phone dialer and still counts the attempt", async () => {
    const opened = vi.spyOn(Linking, "openURL");
    const lead = seed();
    const sessionId = startOrResumeSession(listId).id;
    updateSettings({ dialWith: "phone" });

    const started = await startCall({ leadId: lead.id, sessionId });

    expect(started.ok).toBe(true);
    expect(opened).toHaveBeenCalledWith(`tel:${lead.phonePrimary}`);

    // Working a list has to keep counting, or the queue would offer the same
    // lead forever — the app cannot see the call, but it knows it made it.
    expect(reread(lead.id).attemptCount).toBe(1);
    expect(getDb().select().from(callAttempts).all()).toHaveLength(1);
  });

  it("records the outcome by hand afterwards, and moves the lead on", async () => {
    const lead = seed();
    const sessionId = startOrResumeSession(listId).id;
    updateSettings({ dialWith: "phone" });

    const started = await startCall({ leadId: lead.id, sessionId });
    if (!started.ok) throw new Error("hand-off did not start");
    recordDisposition({ attemptId: started.attempt.id, outcome: "not_interested" });

    // The same disposition path as an in-app call: nothing about recording an
    // outcome depends on having watched the call.
    expect(reread(lead.id).status).toBe("not_interested");
    expect(countReadyNow(listId)).toBe(0);
  });

  it("goes back inside the app when the setting is switched back", async () => {
    const lead = seed();
    const sessionId = startOrResumeSession(listId).id;
    updateSettings({ dialWith: "app" });

    // Twilio is linked but unconfigured here, so an in-app attempt is refused
    // — which is the proof that the call is no longer being handed off.
    const started = await startCall({ leadId: lead.id, sessionId });
    expect(started.ok).toBe(false);
  });
});
