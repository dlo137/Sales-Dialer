import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { callAttempts, leadLists, leads } from "@/db/schema";
import {
  activeAttemptForLead,
  anyActiveAttempt,
  reapAbandonedAttempts,
  redialCall,
  startCall,
} from "@/services/calls";

/**
 * Hanging up and pressing Redial has to count as a second attempt.
 *
 * The screen used to open `tel:` directly, which never touched `attemptCount`,
 * so the dialer sat on "Attempt 1 of 2" no matter how many times the user
 * redialled. Redials now go through `redialCall`, and these tests pin that
 * down along with the max-attempts rule it must not sidestep.
 */

const NOW = () => Math.floor(Date.now() / 1000);

let listId: number;

function addLead(overrides: Record<string, unknown> = {}) {
  const now = NOW();
  return getDb()
    .insert(leads)
    .values({
      listId,
      fullName: "Redial Lead",
      phonePrimary: "+14075550111",
      status: "new",
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
      ...overrides,
    })
    .returning()
    .get();
}

beforeEach(() => {
  const db = getDb();
  db.delete(callAttempts).run();
  db.delete(leads).run();
  db.delete(leadLists).run();

  const now = NOW();
  listId = db
    .insert(leadLists)
    .values({ name: "Redial", createdAt: now, updatedAt: now })
    .returning()
    .get().id;
});

describe("redialling after hanging up", () => {
  it("counts the redial as the second attempt", async () => {
    const lead = addLead();

    const first = await startCall({ leadId: lead.id });
    expect(first.ok).toBe(true);

    const second = await redialCall({ leadId: lead.id });
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    expect(second.attempt.attemptNumber).toBe(2);

    const after = getDb().select().from(leads).where(eq(leads.id, lead.id)).get()!;
    expect(after.attemptCount).toBe(2);
  });

  it("writes a second attempt row rather than reusing the first", async () => {
    const lead = addLead();
    await startCall({ leadId: lead.id });
    await redialCall({ leadId: lead.id });

    const rows = getDb().select().from(callAttempts).all();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.attemptNumber).sort()).toEqual([1, 2]);
  });

  it("closes the abandoned first attempt without inventing an outcome", async () => {
    const lead = addLead();
    const first = await startCall({ leadId: lead.id });
    if (!first.ok) throw new Error("first call did not start");

    await redialCall({ leadId: lead.id });

    const rows = getDb().select().from(callAttempts).all();
    const original = rows.find((r) => r.id === first.attempt.id)!;

    expect(original.callState).toBe("ENDED");
    // The user never said what happened, so nothing may be recorded for them.
    expect(original.outcome).toBeNull();
  });

  it("leaves exactly one attempt live so the timer tracks the newest call", async () => {
    const lead = addLead();
    await startCall({ leadId: lead.id });
    const second = await redialCall({ leadId: lead.id });
    if (!second.ok) throw new Error("redial did not start");

    const live = activeAttemptForLead(lead.id);
    expect(live?.id).toBe(second.attempt.id);

    const dialing = getDb()
      .select()
      .from(callAttempts)
      .all()
      .filter((r) => r.callState === "DIALING");
    expect(dialing).toHaveLength(1);
  });

  it("refuses a redial that would exceed the attempt limit", async () => {
    const lead = addLead();
    await startCall({ leadId: lead.id });
    await redialCall({ leadId: lead.id });

    // Two attempts is the default ceiling; a third must be turned away.
    const third = await redialCall({ leadId: lead.id });
    expect(third.ok).toBe(false);
    if (third.ok) return;
    expect(third.code).toBe("max_attempts");
  });

  it("keeps the last attempt open when the redial is refused", async () => {
    const lead = addLead();
    await startCall({ leadId: lead.id });
    const second = await redialCall({ leadId: lead.id });
    if (!second.ok) throw new Error("redial did not start");

    await redialCall({ leadId: lead.id });

    // A refused redial must not close the live attempt, or the user would be
    // left with a call they can no longer record a disposition for.
    const live = activeAttemptForLead(lead.id);
    expect(live?.id).toBe(second.attempt.id);

    const after = getDb().select().from(leads).where(eq(leads.id, lead.id)).get()!;
    expect(after.attemptCount).toBe(2);
  });

  it("does not let one lead's abandoned call block another lead", async () => {
    const abandoned = addLead({ phonePrimary: "+14075550222" });
    const next = addLead({ phonePrimary: "+14075550333" });

    // The app was force-quit mid-call: this attempt is still DIALING and no
    // screen can ever reach it again.
    await startCall({ leadId: abandoned.id });

    const blocked = await startCall({ leadId: next.id });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.code).toBe("call_in_progress");

    // Mounting the dialer on the next lead clears the orphan.
    expect(reapAbandonedAttempts(next.id)).toBe(1);

    const allowed = await startCall({ leadId: next.id });
    expect(allowed.ok).toBe(true);
  });

  it("keeps the on-screen lead's attempt so it can still be dispositioned", async () => {
    const lead = addLead();
    const started = await startCall({ leadId: lead.id });
    if (!started.ok) throw new Error("call did not start");

    expect(reapAbandonedAttempts(lead.id)).toBe(0);

    const live = activeAttemptForLead(lead.id);
    expect(live?.id).toBe(started.attempt.id);
  });

  it("closes a reaped attempt without erasing it or its outcome slot", async () => {
    const lead = addLead();
    const started = await startCall({ leadId: lead.id });
    if (!started.ok) throw new Error("call did not start");

    reapAbandonedAttempts();

    const row = getDb().select().from(callAttempts).all()[0];
    expect(row.callState).toBe("ENDED");
    expect(row.outcome).toBeNull();
    // The dialer was handed the number, so the attempt still counted.
    const after = getDb().select().from(leads).where(eq(leads.id, lead.id)).get()!;
    expect(after.attemptCount).toBe(1);
    expect(anyActiveAttempt()).toBeNull();
  });

  it("reaps every orphan, not just the newest", async () => {
    const a = addLead({ phonePrimary: "+14075550444" });
    const b = addLead({ phonePrimary: "+14075550555" });
    await startCall({ leadId: a.id });
    reapAbandonedAttempts(b.id); // pretend the dialer moved to b
    await startCall({ leadId: b.id });

    // Both leads now have history; only b's call is open.
    getDb()
      .update(callAttempts)
      .set({ callState: "DIALING" })
      .where(eq(callAttempts.leadId, a.id))
      .run();

    expect(reapAbandonedAttempts()).toBe(2);
    expect(anyActiveAttempt()).toBeNull();
  });

  it("starts a first attempt when nothing is live", async () => {
    const lead = addLead();

    const only = await redialCall({ leadId: lead.id });
    expect(only.ok).toBe(true);
    if (!only.ok) return;
    expect(only.attempt.attemptNumber).toBe(1);
  });
});
