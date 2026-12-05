import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parsePhone } from "@/lib/phone";
import {
  chooseCallerId,
  decideStart,
  parseFallback,
  rowAfterPhoneChange,
  userIdFromClient,
  withinRateLimit,
  type CallerIdRow,
} from "../supabase/functions/_shared/callerIdRules";
import { normalizeE164 } from "../supabase/functions/_shared/phone";
import { computeTwilioSignature, isValidTwilioSignature } from "../supabase/functions/_shared/twilioSignature";

/*
 * The caller-ID rules the Edge Functions run, imported from the functions'
 * own source: these tests check the code that is deployed.
 */

const ME = "6f1c2b3a-1111-4a2b-9c3d-000000000001";
const OTHER = "6f1c2b3a-2222-4a2b-9c3d-000000000002";
const MINE = "+14075550100";
const SHARED = "+18885550000";
const NOW = Date.UTC(2026, 11, 5, 12);

function row(patch: Partial<CallerIdRow> = {}): CallerIdRow {
  return { user_id: ME, phone_e164: MINE, status: "verified", twilio_caller_id_sid: "PN1", ...patch };
}

describe("profile number normalization", () => {
  const inputs = [
    "(407) 555-0100",
    "407.555.0100",
    "+1 407 555 0100",
    "1-407-555-0100",
    "011 44 20 7946 0958",
    "+44 20 7946 0958",
    "407-555-0100 ext 12",
    "911",
    "555-0100",
    "123",
    "call me",
    "",
  ];

  it.each(inputs)("agrees with the app's parsePhone for %j", (input) => {
    expect(normalizeE164(input, "US")).toBe(parsePhone(input, "US").e164);
  });

  it("produces E.164, and nothing for what isn't a number", () => {
    expect(normalizeE164("(407) 555-0100")).toBe(MINE);
    expect(normalizeE164("020 7946 0958", "GB")).toBe("+442079460958");
    expect(normalizeE164(null)).toBeNull();
    expect(normalizeE164(4075550100)).toBeNull();
  });
});

describe("Twilio webhook signature", () => {
  const url = "https://example.supabase.co/functions/v1/caller-id-status";
  const form: [string, string][] = [
    ["VerificationStatus", "success"],
    ["To", MINE],
    ["AccountSid", "AC123"],
  ];
  const token = "test-auth-token";

  it("matches Twilio's algorithm: URL + sorted key/value pairs, HMAC-SHA1, base64", async () => {
    const expected = createHmac("sha1", token)
      .update(`${url}AccountSidAC123To${MINE}VerificationStatussuccess`)
      .digest("base64");
    expect(await computeTwilioSignature(token, url, form)).toBe(expected);
  });

  it("accepts the right signature and rejects anything else", async () => {
    const signature = await computeTwilioSignature(token, url, form);
    const check = (patch: Partial<Parameters<typeof isValidTwilioSignature>[0]>) =>
      isValidTwilioSignature({ authToken: token, signature, urls: [url], form, ...patch });

    expect(await check({})).toBe(true);
    expect(await check({ urls: ["https://evil.example/x", url] })).toBe(true);
    expect(await check({ signature: null })).toBe(false);
    expect(await check({ signature: signature.slice(1) })).toBe(false);
    expect(await check({ authToken: "wrong" })).toBe(false);
    expect(await check({ urls: [`${url}?x=1`] })).toBe(false);
    // A changed field (here, the result) breaks it.
    expect(await check({ form: [["VerificationStatus", "failed"], ...form.slice(1)] })).toBe(false);
    expect(await check({ authToken: "" })).toBe(false);
  });
});

describe("starting verification: uniqueness and ownership", () => {
  const base = {
    userId: ME,
    phone: MINE as string | null,
    sharedCallerId: SHARED,
    holder: null as CallerIdRow | null,
    verifiedOnTwilio: false,
    attemptTimes: [] as number[],
    now: NOW,
  };

  it("verifies a free number", () => {
    expect(decideStart(base)).toEqual({ kind: "verify" });
  });

  it("refuses without a profile number, and the dialer's own number", () => {
    expect(decideStart({ ...base, phone: null })).toMatchObject({ kind: "reject", code: "no_profile_phone" });
    expect(decideStart({ ...base, phone: SHARED })).toMatchObject({ kind: "reject", code: "shared_number" });
  });

  it("lets a number held by another user be claimed, by verifying it", () => {
    expect(decideStart({ ...base, holder: row({ user_id: OTHER }), verifiedOnTwilio: true })).toEqual({
      kind: "claim",
      fromUserId: OTHER,
    });
  });

  it("re-verifies a number Twilio lists with no owner here", () => {
    expect(decideStart({ ...base, verifiedOnTwilio: true })).toEqual({ kind: "claim", fromUserId: null });
  });

  it("treats the user's own number on Twilio's list as verified, even if a webhook was missed", () => {
    expect(decideStart({ ...base, holder: row(), verifiedOnTwilio: true })).toEqual({ kind: "already_verified" });
    expect(decideStart({ ...base, holder: row({ status: "pending" }), verifiedOnTwilio: true })).toEqual({
      kind: "already_verified",
    });
    // Not on Twilio's list (removed there): verify again.
    expect(decideStart({ ...base, holder: row(), verifiedOnTwilio: false })).toEqual({ kind: "verify" });
  });

  it("allows 3 starts an hour", () => {
    const minutesAgo = (m: number) => NOW - m * 60 * 1000;
    expect(withinRateLimit([minutesAgo(5), minutesAgo(10)], NOW)).toBe(true);
    expect(withinRateLimit([minutesAgo(5), minutesAgo(10), minutesAgo(50)], NOW)).toBe(false);
    expect(withinRateLimit([minutesAgo(5), minutesAgo(10), minutesAgo(61)], NOW)).toBe(true);
    expect(decideStart({ ...base, attemptTimes: [minutesAgo(1), minutesAgo(2), minutesAgo(3)] })).toMatchObject({
      kind: "reject",
      code: "rate_limited",
    });
  });
});

describe("profile number change", () => {
  it("drops the caller ID when the number changes, so it must be verified again", () => {
    expect(rowAfterPhoneChange(row(), "+14075550199")).toBe("remove");
    expect(rowAfterPhoneChange(row({ status: "pending" }), "+14075550199")).toBe("remove");
    expect(rowAfterPhoneChange(row(), MINE)).toBe("keep");
    expect(rowAfterPhoneChange(null, MINE)).toBe("none");
  });

  it("stops using the old number at once, even before its row is removed", () => {
    const choice = chooseCallerId({
      row: row(),
      profilePhone: "+14075550199",
      fallback: "block",
      sharedCallerId: SHARED,
      hasUser: true,
    });
    expect(choice).toMatchObject({ kind: "block", reason: "stale" });
  });
});

describe("TwiML caller ID", () => {
  const cases: { name: string; row: CallerIdRow | null; profile: string | null; hasUser?: boolean; gap?: string }[] = [
    { name: "verified", row: row(), profile: MINE },
    { name: "pending", row: row({ status: "pending" }), profile: MINE, gap: "pending" },
    { name: "failed", row: row({ status: "failed" }), profile: MINE, gap: "failed" },
    { name: "none", row: null, profile: MINE, gap: "none" },
    { name: "stale number", row: row(), profile: "+14075550199", gap: "stale" },
    { name: "no profile number", row: row(), profile: null, gap: "stale" },
    { name: "no user (older build)", row: null, profile: null, hasUser: false, gap: "no_user" },
  ];

  for (const fallback of ["block", "shared"] as const) {
    it.each(cases)(`$name with fallback=${fallback}`, ({ row: r, profile, hasUser = true, gap }) => {
      const choice = chooseCallerId({ row: r, profilePhone: profile, fallback, sharedCallerId: SHARED, hasUser });
      if (!gap) expect(choice).toEqual({ kind: "own", callerId: MINE });
      else if (fallback === "shared") expect(choice).toEqual({ kind: "shared", callerId: SHARED, reason: gap });
      else expect(choice).toMatchObject({ kind: "block", reason: gap });
    });
  }

  it("blocks under `shared` when there is no shared number to fall back to", () => {
    expect(
      chooseCallerId({ row: null, profilePhone: MINE, fallback: "shared", sharedCallerId: null, hasUser: true }),
    ).toMatchObject({ kind: "block" });
  });

  it("defaults the fallback to block", () => {
    expect(parseFallback(undefined)).toBe("block");
    expect(parseFallback("nonsense")).toBe("block");
    expect(parseFallback(" Shared ")).toBe("shared");
  });

  it("reads the user only from Twilio's client identity", () => {
    expect(userIdFromClient(`client:${ME}`)).toBe(ME);
    expect(userIdFromClient("client:dialer-dev-user")).toBeNull();
    expect(userIdFromClient(MINE)).toBeNull();
    expect(userIdFromClient(null)).toBeNull();
  });
});
