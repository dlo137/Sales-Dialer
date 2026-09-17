import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { callAttempts, leadLists, leads } from "@/db/schema";
import {
  invalidatePickupModel,
  pickedUp,
  pickupModel,
  stateAfter,
  tallyOwnCalls,
  type OwnCall,
} from "@/lib/dialing/history";
import { emptyTallies } from "@/lib/dialing/model";
import { exportCallHistoryCsv } from "@/services/export";

/**
 * Counting this app's own calls for the pickup model.
 *
 * The one rule everything here serves: a call is counted against what was
 * known *before* it. A later outcome must never change the state an earlier
 * call is filed under, and notes that may have been rewritten after a call
 * are not trusted to describe it.
 */

const PRIMARY = "+14075550100";
const ALTERNATE = "+14075550199";

function call(leadId: number, outcome: string | null, extra: Partial<OwnCall> = {}): OwnCall {
  return { leadId, outcome, phoneNumber: PRIMARY, phoneSecondary: null, hasNotes: false, ...extra };
}

describe("what counts as picked up", () => {
  it("follows the outcome table's 'reached' flag, and leaves 'other' out", () => {
    expect(pickedUp("answered")).toBe(1);
    expect(pickedUp("not_interested")).toBe(1);
    expect(pickedUp("wrong_number")).toBe(1);
    expect(pickedUp("dnc")).toBe(1);
    expect(pickedUp("no_answer")).toBe(0);
    expect(pickedUp("voicemail")).toBe(0);
    expect(pickedUp("busy")).toBe(0);
    expect(pickedUp("bad_number")).toBe(0);
    expect(pickedUp("disconnected")).toBe(0);
    expect(pickedUp("other")).toBeNull();
  });

  it("reads a lead's state from its last outcome", () => {
    expect(stateAfter(null)).toBe("fresh");
    expect(stateAfter("no_answer")).toBe("no_answer");
    expect(stateAfter("voicemail")).toBe("voicemail");
    expect(stateAfter("busy")).toBe("busy");
    expect(stateAfter("other")).toBe("fresh");
  });
});

describe("tallying calls", () => {
  it("files each call under the outcome of the call before it, never after", () => {
    const tallies = tallyOwnCalls([call(1, "no_answer"), call(1, "answered")]);

    // The first call knew nothing; the second came after a no-answer.
    expect(tallies.fresh).toEqual({ pickups: 0, dials: 1 });
    expect(tallies.no_answer).toEqual({ pickups: 1, dials: 1 });
    expect(tallies.voicemail).toEqual({ pickups: 0, dials: 0 });
  });

  it("keeps each lead's history separate", () => {
    const tallies = tallyOwnCalls([call(1, "busy"), call(2, "answered"), call(2, "no_answer")]);

    expect(tallies.fresh).toEqual({ pickups: 1, dials: 2 });
    // Lead 2's answered call closed it, so its later call is not counted.
    expect(tallies.busy).toEqual({ pickups: 0, dials: 0 });
    expect(tallies.no_answer).toEqual({ pickups: 0, dials: 0 });
  });

  it("leaves out leads with team notes, which a re-import may have rewritten", () => {
    const tallies = tallyOwnCalls([call(1, "answered", { hasNotes: true }), call(2, "no_answer")]);

    expect(tallies.fresh).toEqual({ pickups: 0, dials: 1 });
  });

  it("does not count the alternate number, but lets its outcome inform the next call", () => {
    const tallies = tallyOwnCalls([
      call(1, "no_answer"),
      call(1, "voicemail", { phoneNumber: ALTERNATE, phoneSecondary: ALTERNATE }),
      call(1, "answered", { phoneSecondary: ALTERNATE }),
    ]);

    expect(tallies.fresh).toEqual({ pickups: 0, dials: 1 });
    expect(tallies.no_answer).toEqual({ pickups: 0, dials: 0 });
    // What the lead's last_outcome held when the main number was called again.
    expect(tallies.voicemail).toEqual({ pickups: 1, dials: 1 });
  });

  it("skips calls with no known result without losing the lead's history", () => {
    const tallies = tallyOwnCalls([call(1, "busy"), call(1, null), call(1, "other"), call(1, "no_answer")]);

    // "other" is not counted, but it is what last_outcome held before the
    // no-answer, and it reads as no result: that call is filed as fresh too.
    expect(tallies.fresh).toEqual({ pickups: 0, dials: 2 });
    expect(tallies.busy).toEqual({ pickups: 0, dials: 0 });
    expect(Object.values(tallies).reduce((s, t) => s + t.dials, 0)).toBe(2);
  });

  it("returns empty counts for no calls", () => {
    expect(tallyOwnCalls([])).toEqual(emptyTallies());
  });
});

describe("the live model", () => {
  let listId: number;
  let tail = 0;

  function seedLead(fields: Record<string, unknown> = {}) {
    const now = Math.floor(Date.now() / 1000);
    tail += 1;
    return getDb()
      .insert(leads)
      .values({
        listId,
        fullName: `Lead ${tail}`,
        phonePrimary: `+1407555${2000 + tail}`,
        status: "attempted",
        attemptCount: 0,
        createdAt: now,
        updatedAt: now,
        ...fields,
      })
      .returning()
      .get();
  }

  function seedCall(leadId: number, attemptNumber: number, outcome: string | null, callState = "ENDED") {
    const lead = getDb().select().from(leads).all().find((row) => row.id === leadId)!;
    return getDb()
      .insert(callAttempts)
      .values({
        leadId,
        listId,
        attemptNumber,
        phoneNumber: lead.phonePrimary!,
        callState,
        outcome,
        startedAt: 1_789_600_000 + attemptNumber * 60,
        createdAt: 1_789_600_000 + attemptNumber * 60,
      })
      .returning()
      .get();
  }

  beforeEach(() => {
    const db = getDb();
    db.delete(callAttempts).run();
    db.delete(leads).run();
    db.delete(leadLists).run();
    invalidatePickupModel();
    const now = Math.floor(Date.now() / 1000);
    listId = db.insert(leadLists).values({ name: "History", createdAt: now, updatedAt: now }).returning().get().id;
  });

  it("counts finished calls, in the order they were made", () => {
    const lead = seedLead();
    // Inserted out of order on purpose: attempt number decides the order.
    seedCall(lead.id, 2, "answered");
    seedCall(lead.id, 1, "voicemail");

    const model = pickupModel();
    expect(model.own.fresh).toEqual({ pickups: 0, dials: 1 });
    expect(model.own.voicemail).toEqual({ pickups: 1, dials: 1 });
    expect(model.ownCalls).toBe(2);
    expect(model.clock).toBe(2);
  });

  it("ignores calls still in progress, but ticks the clock for every finished one", () => {
    const lead = seedLead();
    const noted = seedLead({ coworkerNotes: JSON.stringify({ DW: "na" }) });
    seedCall(lead.id, 1, "no_answer");
    seedCall(lead.id, 2, null, "DIALING");
    seedCall(noted.id, 1, "answered");

    const model = pickupModel();
    expect(model.ownCalls).toBe(1);
    // The noted lead's call is not counted, but it did happen.
    expect(model.clock).toBe(2);
  });

  it("notices a new call without being told, and returns the same model when nothing changed", () => {
    const lead = seedLead();
    seedCall(lead.id, 1, "no_answer");
    const first = pickupModel();

    expect(pickupModel()).toBe(first);

    seedCall(lead.id, 2, "busy");
    const second = pickupModel();
    expect(second).not.toBe(first);
    expect(second.own.no_answer).toEqual({ pickups: 0, dials: 1 });
  });

  it("picks up an outcome written onto a call that had already ended once invalidated", () => {
    const lead = seedLead();
    const attempt = seedCall(lead.id, 1, null);
    expect(pickupModel().ownCalls).toBe(0);

    getDb().update(callAttempts).set({ outcome: "answered" }).run();
    invalidatePickupModel();

    expect(pickupModel().own.fresh).toEqual({ pickups: 1, dials: 1 });
    expect(attempt.id).toBeGreaterThan(0);
  });
});

describe("the call-history export", () => {
  let listId: number;

  beforeEach(() => {
    const db = getDb();
    db.delete(callAttempts).run();
    db.delete(leads).run();
    db.delete(leadLists).run();
    const now = Math.floor(Date.now() / 1000);
    listId = db.insert(leadLists).values({ name: "Export", createdAt: now, updatedAt: now }).returning().get().id;
  });

  it("writes one row per call, with what was known before each one", () => {
    const db = getDb();
    const lead = db
      .insert(leads)
      .values({
        listId,
        fullName: "Pat Doe",
        phonePrimary: PRIMARY,
        phoneSecondary: ALTERNATE,
        status: "attempted",
        attemptCount: 3,
        city: "Wilmington",
        notes: "na, vm left",
        createdAt: 1_789_000_000,
        updatedAt: 1_789_000_000,
      })
      .returning()
      .get();
    const add = (attemptNumber: number, phoneNumber: string, outcome: string | null, answeredAt: number | null) =>
      db
        .insert(callAttempts)
        .values({
          leadId: lead.id,
          listId,
          attemptNumber,
          phoneNumber,
          callState: "ENDED",
          outcome,
          provider: "twilio",
          startedAt: 1_789_600_000 + attemptNumber,
          answeredAt,
          endedAt: 1_789_600_030 + attemptNumber,
          durationSeconds: 5,
          createdAt: 1_789_600_000 + attemptNumber,
        })
        .run();
    add(1, PRIMARY, "busy", null);
    add(2, PRIMARY, null, null);
    add(3, ALTERNATE, "answered", 1_789_600_010);

    const [header, ...rows] = exportCallHistoryCsv(listId).replace(/^﻿/, "").trim().split("\r\n");
    const columns = header.split(",");
    const cell = (row: string, name: string) => row.split(",")[columns.indexOf(name)];

    expect(rows).toHaveLength(3);
    expect(rows.map((row) => cell(row, "line"))).toEqual(["primary", "primary", "alternate"]);
    expect(rows.map((row) => cell(row, "picked_up"))).toEqual(["0", "", "1"]);
    expect(rows.map((row) => cell(row, "previous_outcome"))).toEqual(["", "busy", "busy"]);
    expect(rows.map((row) => cell(row, "state_before_from_calls"))).toEqual(["fresh", "busy", "busy"]);
    expect(cell(rows[0], "area_code")).toBe("407");
    expect(cell(rows[0], "started_at_utc")).toBe(new Date(1_789_600_001 * 1000).toISOString());
    expect(cell(rows[2], "answered_at_utc")).toBe(new Date(1_789_600_010 * 1000).toISOString());
    expect(cell(rows[0], "lead_imported_at_utc")).toBe(new Date(1_789_000_000 * 1000).toISOString());
    // Team notes are labelled as they stand at export, and quoted safely.
    expect(columns).toContain("team_notes_at_export");
    expect(rows[0]).toContain('"na, vm left"');
  });
});
