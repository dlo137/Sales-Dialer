import { parseFallback, type CallerIdFallback } from "./callerIdRules.ts";

/** Shared settings for the caller-ID functions, read from function secrets. */

/** E.164: a leading +, a non-zero country digit, then 7-14 more digits. */
export const E164 = /^\+[1-9]\d{7,14}$/;

/** The shared Twilio number, or null when it isn't set or isn't E.164. */
export function sharedCallerId(): string | null {
  const value = Deno.env.get("TWILIO_CALLER_ID")?.trim();
  return value && E164.test(value) ? value : null;
}

export function callerIdFallback(): CallerIdFallback {
  return parseFallback(Deno.env.get("CALLER_ID_FALLBACK"));
}

/** Region used for numbers typed without a country code. */
export function defaultRegion(): string {
  return Deno.env.get("DEFAULT_PHONE_REGION")?.trim().toUpperCase() || "US";
}

/**
 * The public URL of one of this project's functions: what Twilio calls, and
 * so what it signs. The function can't read it off the request, which arrives
 * through a proxy. PUBLIC_FUNCTIONS_URL overrides it for a custom domain.
 */
export function functionUrl(name: string): string {
  const base =
    Deno.env.get("PUBLIC_FUNCTIONS_URL")?.trim().replace(/\/+$/, "") ||
    `${(Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "")}/functions/v1`;
  return `${base}/${name}`;
}

/** The URLs Twilio may have signed for a request to `name`, query string kept. */
export function signedUrlsFor(name: string, req: Request): string[] {
  const query = new URL(req.url).search;
  const url = functionUrl(name);
  return [`${url}${query}`, `${url}/${query}`];
}

export function twilioAuthToken(): string | null {
  return Deno.env.get("TWILIO_AUTH_TOKEN")?.trim() || null;
}

/** JSON error the app can show: `code` to branch on, `message` for people. */
export function errorResponse(status: number, code: string, message: string): Response {
  return Response.json({ error: code, message }, { status });
}
