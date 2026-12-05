import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { callAttempts, leadLists, leads, settings } from "@/db/schema";
import { isCallerIdReady, setCallerIdState } from "@/lib/callerId/state";
import { registerPhone } from "@/services/account";
import { dialNumber, startCall } from "@/services/calls";

/*
 * In-app (Twilio) calls wait for a verified caller ID. The provider is faked
 * as Twilio so the gate in the call service runs; the phone's own dialer
 * isn't gated, which every other test file covers.
 */
const placeCall = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, providerCallId: "CA1" })));

vi.mock("@/lib/calling", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/calling")>();
  return {
    ...original,
    getCallProvider: () => ({
      name: "twilio",
      preflight: async () => ({ ok: true as const }),
      placeCall,
      endCall: async () => undefined,
    }),
  };
});

const db = getDb();
const MINE = "+14075550100";

function seedLead() {
  const list = db.insert(leadLists).values({ name: "L", sourceType: "manual" }).returning().get();
  return db
    .insert(leads)
    .values({ listId: list.id, fullName: "Ann", phonePrimary: "+14075550111", phonePrimaryRaw: "+14075550111" })
    .returning()
    .get();
}

beforeEach(() => {
  db.delete(callAttempts).run();
  db.delete(leads).run();
  db.delete(leadLists).run();
  db.delete(settings).run();
  placeCall.mockClear();
  registerPhone(MINE);
});

describe("caller ID gate", () => {
  it("is ready only for a verified, current number, or with the shared fallback", () => {
    expect(isCallerIdReady(MINE, { status: "verified", phone: MINE, fallback: "block" })).toBe(true);
    expect(isCallerIdReady(MINE, { status: "pending", phone: MINE, fallback: "block" })).toBe(false);
    expect(isCallerIdReady(MINE, { status: "verified", phone: "+14075550199", fallback: "block" })).toBe(false);
    expect(isCallerIdReady(MINE, { status: "none", phone: null, fallback: "shared" })).toBe(true);
  });

  it("refuses an unverified in-app call before writing or dialing anything", async () => {
    const lead = seedLead();
    expect(await startCall({ leadId: lead.id })).toMatchObject({ ok: false, code: "caller_id_unverified" });
    expect(await dialNumber("4075550199", () => {})).toMatchObject({ ok: false, code: "caller_id_unverified" });
    expect(db.select().from(callAttempts).all()).toHaveLength(0);
    expect(placeCall).not.toHaveBeenCalled();
  });

  it("dials once verified, and stops again when the profile number changes", async () => {
    const lead = seedLead();
    setCallerIdState({ status: "verified", phone: MINE, fallback: "block" });
    expect(await startCall({ leadId: lead.id })).toMatchObject({ ok: true });
    expect(placeCall).toHaveBeenCalledTimes(1);

    registerPhone("+14075550199");
    expect(await dialNumber("4075550199", () => {})).toMatchObject({ ok: false, code: "caller_id_unverified" });
  });

  it("dials unverified when the server falls back to the shared number", async () => {
    setCallerIdState({ status: "none", phone: null, fallback: "shared" });
    expect(await dialNumber("4075550199", () => {})).toMatchObject({ ok: true });
  });
});
