import { withSupabase } from "npm:@supabase/server@^1";
import { errorResponse } from "../_shared/env.ts";
import { planFromSubscriber, type Plan } from "../_shared/planRules.ts";

/**
 * Check the signed-in user's plan with RevenueCat and save it on the profile.
 *
 * The app logs in to RevenueCat with its Supabase user id, so that id is the
 * RevenueCat app user id here. The answer comes from RevenueCat's API with
 * the project's secret key, never from the app, so a client can't make itself
 * Pro. The profile is written only when the plan changed, and that write is
 * what Realtime sends back to the app.
 */

const TRACE = "[trace] plan-sync";
const REVENUECAT_TIMEOUT_MS = 8000;

export default {
  fetch: withSupabase({ auth: "user", cors: "default" }, async (req, ctx) => {
    if (req.method !== "POST") return errorResponse(405, "method_not_allowed", "Use POST.");
    const userId = ctx.userClaims?.id;
    if (!userId) return errorResponse(401, "unauthorized", "Sign in first.");

    const secret = Deno.env.get("REVENUECAT_SECRET_API_KEY")?.trim();
    if (!secret) {
      console.error(`${TRACE}: REVENUECAT_SECRET_API_KEY is not set`);
      return errorResponse(503, "plan_check_unavailable", "Your plan can't be checked right now.");
    }

    let plan: Plan;
    try {
      const response = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(userId)}`, {
        headers: { Authorization: `Bearer ${secret}`, Accept: "application/json" },
        signal: AbortSignal.timeout(REVENUECAT_TIMEOUT_MS),
      });
      if (!response.ok) {
        console.error(`${TRACE}: RevenueCat answered ${response.status} for user=${userId}`);
        return errorResponse(502, "store_unreachable", "Couldn't reach the store. Try again in a moment.");
      }
      plan = planFromSubscriber(await response.json(), new Date());
    } catch (error) {
      console.error(`${TRACE}: RevenueCat request failed: ${error instanceof Error ? error.message : "unknown"}`);
      return errorResponse(502, "store_unreachable", "Couldn't reach the store. Try again in a moment.");
    }

    const admin = ctx.supabaseAdmin;
    const { data: changed, error } = await admin
      .from("profiles")
      .update({ plan, plan_updated_at: new Date().toISOString() })
      .eq("id", userId)
      .neq("plan", plan)
      .select("id");
    if (error) {
      console.error(`${TRACE}: profile save failed: ${error.message}`);
      return errorResponse(500, "server_error", "Couldn't save your plan.");
    }
    if ((changed?.length ?? 0) > 0) console.log(`${TRACE}: plan is now ${plan} for user=${userId}`);

    return Response.json({ plan });
  }),
};
