import { withSupabase } from "npm:@supabase/server@^1";
import { callerIdFallback, errorResponse } from "../_shared/env.ts";

/**
 * The signed-in user's caller ID, as the app shows and polls it.
 *
 * Also says what the server does without one (`fallback`), so the app can
 * stop a call before it is placed rather than after Twilio refuses it.
 */
export default {
  fetch: withSupabase({ auth: "user", cors: "default" }, async (req, ctx) => {
    if (req.method !== "POST" && req.method !== "GET") return errorResponse(405, "method_not_allowed", "Use POST.");
    const userId = ctx.userClaims?.id;
    if (!userId) return errorResponse(401, "unauthorized", "Sign in first.");

    // The user's own client: row-level security limits both reads to them.
    const [{ data: row }, { data: profile }] = await Promise.all([
      ctx.supabase
        .from("user_caller_ids")
        .select("phone_e164, status, verified_at")
        .eq("user_id", userId)
        .maybeSingle<{ phone_e164: string; status: string; verified_at: string | null }>(),
      ctx.supabase
        .from("profiles")
        .select("phone_e164")
        .eq("id", userId)
        .maybeSingle<{ phone_e164: string | null }>(),
    ]);

    // A verified number that is no longer the profile's can't be used.
    const stale = row !== null && row.phone_e164 !== profile?.phone_e164;
    return Response.json({
      status: !row ? "none" : stale ? "none" : row.status,
      phoneE164: row?.phone_e164 ?? null,
      profilePhoneE164: profile?.phone_e164 ?? null,
      verifiedAt: row?.verified_at ?? null,
      fallback: callerIdFallback(),
    });
  }),
};
