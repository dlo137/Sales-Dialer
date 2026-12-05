import { ensureSession, getSupabase, isSupabaseConfigured, SupabaseNotConfiguredError } from "@/lib/supabase";

/**
 * Fetching the Twilio Voice access token.
 *
 * The token is minted by the `twilio-token` Edge Function and is the only
 * Twilio credential the app ever holds: it lasts an hour and grants nothing
 * beyond starting an outgoing call through one TwiML app. It is kept in memory
 * for its lifetime and never written to disk — not to SQLite, not to
 * SecureStore — so closing the app discards it.
 */

const FUNCTION_NAME = "twilio-token";

/** Refresh this far before expiry, so a call never starts on a dying token. */
const REFRESH_MARGIN_SECONDS = 120;

export class TwilioTokenError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "TwilioTokenError";
    this.code = code;
  }
}

type CachedToken = { token: string; expiresAtSeconds: number };

let cached: CachedToken | null = null;

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** Drop the cached token — used when Twilio rejects it mid-session. */
export function clearCachedTwilioToken(): void {
  cached = null;
}

function parseResponse(data: unknown): CachedToken {
  if (typeof data !== "object" || data === null) {
    throw new TwilioTokenError("malformed_response", "The token service returned an unexpected response.");
  }

  const { token, expiresIn } = data as { token?: unknown; expiresIn?: unknown };

  if (typeof token !== "string" || token.trim().length === 0) {
    throw new TwilioTokenError("missing_token", "The token service did not return a token.");
  }

  // A token is three dot-separated base64url segments. Checking the shape here
  // turns a confusing native-side failure into a clear one.
  if (token.split(".").length !== 3) {
    throw new TwilioTokenError("malformed_token", "The token service returned a malformed token.");
  }

  const ttl = typeof expiresIn === "number" && expiresIn > 0 ? expiresIn : 60 * 60;

  return { token, expiresAtSeconds: nowSeconds() + ttl };
}

/**
 * A Twilio Voice access token, minted on demand and reused until it nears
 * expiry — a dialing session places many calls and should not pay for a round
 * trip on each one.
 */
export async function getTwilioAccessToken(): Promise<string> {
  if (cached && cached.expiresAtSeconds - REFRESH_MARGIN_SECONDS > nowSeconds()) {
    return cached.token;
  }

  if (!isSupabaseConfigured()) {
    throw new TwilioTokenError(
      "not_configured",
      "Calling is not configured.\nSet EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY.",
    );
  }

  // The token is issued to the signed-in user: their id is the identity the
  // voice webhook uses to pick their caller ID.
  try {
    await ensureSession();
  } catch {
    throw new TwilioTokenError("sign_in_failed", "Could not reach the calling service. Check your connection.");
  }

  let response: { data: unknown; error: unknown };
  try {
    response = await getSupabase().functions.invoke(FUNCTION_NAME, {
      method: "POST",
      body: {},
    });
  } catch (error) {
    if (error instanceof SupabaseNotConfiguredError) {
      throw new TwilioTokenError("not_configured", error.message);
    }
    throw new TwilioTokenError(
      "request_failed",
      "Could not reach the calling service. Check your connection.",
    );
  }

  if (response.error) {
    const message =
      response.error instanceof Error ? response.error.message : "The calling service rejected the request.";
    throw new TwilioTokenError("request_failed", message);
  }

  cached = parseResponse(response.data);
  return cached.token;
}

/** Drop the cached token, after the account behind it is deleted. */
export function clearTwilioToken(): void {
  cached = null;
}
