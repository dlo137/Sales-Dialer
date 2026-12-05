import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The token service, with Supabase mocked out.
 *
 * No live Twilio or Supabase account is involved: the point is that every way
 * the Edge Function can disappoint us turns into a clear, typed error rather
 * than an undefined token reaching the native SDK.
 */

const invoke = vi.fn();
let supabaseConfigured = true;

class FakeNotConfigured extends Error {}

vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => supabaseConfigured,
  getSupabase: () => ({ functions: { invoke } }),
  // Signed in already: the token is issued to this user.
  ensureSession: async () => "6f1c2b3a-1111-4a2b-9c3d-000000000001",
  signOut: async () => undefined,
  SupabaseNotConfiguredError: FakeNotConfigured,
}));

/** A structurally valid access token: three base64url segments. */
const VALID_TOKEN = "header.payload.signature";

/** Fresh module each time, so the in-memory token cache starts empty. */
async function loadService() {
  vi.resetModules();
  return import("@/services/twilio");
}

beforeEach(() => {
  invoke.mockReset();
  supabaseConfigured = true;
});

describe("getTwilioAccessToken", () => {
  it("returns the token the edge function minted", async () => {
    invoke.mockResolvedValue({ data: { token: VALID_TOKEN, expiresIn: 3600 }, error: null });
    const { getTwilioAccessToken } = await loadService();

    await expect(getTwilioAccessToken()).resolves.toBe(VALID_TOKEN);
    expect(invoke).toHaveBeenCalledWith("twilio-token", { method: "POST", body: {} });
  });

  it("reuses a live token instead of paying for a round trip per call", async () => {
    invoke.mockResolvedValue({ data: { token: VALID_TOKEN, expiresIn: 3600 }, error: null });
    const { getTwilioAccessToken } = await loadService();

    await getTwilioAccessToken();
    await getTwilioAccessToken();

    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("re-mints once the cached token is close to expiring", async () => {
    // Shorter than the two-minute refresh margin, so it is already stale.
    invoke.mockResolvedValue({ data: { token: VALID_TOKEN, expiresIn: 30 }, error: null });
    const { getTwilioAccessToken } = await loadService();

    await getTwilioAccessToken();
    await getTwilioAccessToken();

    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("drops the cached token on request", async () => {
    invoke.mockResolvedValue({ data: { token: VALID_TOKEN, expiresIn: 3600 }, error: null });
    const { getTwilioAccessToken, clearCachedTwilioToken } = await loadService();

    await getTwilioAccessToken();
    clearCachedTwilioToken();
    await getTwilioAccessToken();

    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("fails without reaching the network when Supabase is unconfigured", async () => {
    supabaseConfigured = false;
    const { getTwilioAccessToken } = await loadService();

    await expect(getTwilioAccessToken()).rejects.toMatchObject({ code: "not_configured" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("reports an edge function error", async () => {
    invoke.mockResolvedValue({ data: null, error: new Error("Function returned 500") });
    const { getTwilioAccessToken } = await loadService();

    await expect(getTwilioAccessToken()).rejects.toMatchObject({
      code: "request_failed",
      message: "Function returned 500",
    });
  });

  it("reports a network failure", async () => {
    invoke.mockRejectedValue(new TypeError("Network request failed"));
    const { getTwilioAccessToken } = await loadService();

    await expect(getTwilioAccessToken()).rejects.toMatchObject({ code: "request_failed" });
  });

  it("rejects a response with no token", async () => {
    invoke.mockResolvedValue({ data: { expiresIn: 3600 }, error: null });
    const { getTwilioAccessToken } = await loadService();

    await expect(getTwilioAccessToken()).rejects.toMatchObject({ code: "missing_token" });
  });

  it("rejects a token that is not a JWT", async () => {
    invoke.mockResolvedValue({ data: { token: "not-a-jwt" }, error: null });
    const { getTwilioAccessToken } = await loadService();

    await expect(getTwilioAccessToken()).rejects.toMatchObject({ code: "malformed_token" });
  });

  it("rejects a response that is not an object", async () => {
    invoke.mockResolvedValue({ data: null, error: null });
    const { getTwilioAccessToken } = await loadService();

    await expect(getTwilioAccessToken()).rejects.toMatchObject({ code: "malformed_response" });
  });

  it("does not cache a failed mint", async () => {
    invoke.mockResolvedValueOnce({ data: { token: "" }, error: null });
    invoke.mockResolvedValueOnce({ data: { token: VALID_TOKEN, expiresIn: 3600 }, error: null });
    const { getTwilioAccessToken } = await loadService();

    await expect(getTwilioAccessToken()).rejects.toMatchObject({ code: "missing_token" });
    await expect(getTwilioAccessToken()).resolves.toBe(VALID_TOKEN);
  });
});
