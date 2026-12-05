import { withSupabase } from "npm:@supabase/server@^1";
import type { CallerIdRow } from "../_shared/callerIdRules.ts";
import { errorResponse } from "../_shared/env.ts";
import { readTwilioConfig, removeCallerIdFromTwilio } from "../_shared/twilio.ts";

/**
 * Delete the signed-in user's account.
 *
 * Their verified caller ID comes off Twilio first, while the row still says
 * which it is; then the auth user is deleted, which cascades to the profile,
 * the caller-ID row, attempts and call reports.
 */

const TRACE = "[trace] account-delete";

export default {
  fetch: withSupabase({ auth: "user", cors: "default" }, async (req, ctx) => {
    if (req.method !== "POST") return errorResponse(405, "method_not_allowed", "Use POST.");
    const userId = ctx.userClaims?.id;
    if (!userId) return errorResponse(401, "unauthorized", "Sign in first.");
    const admin = ctx.supabaseAdmin;

    const { data: row } = await admin
      .from("user_caller_ids")
      .select("user_id, phone_e164, status, twilio_caller_id_sid")
      .eq("user_id", userId)
      .maybeSingle<CallerIdRow>();

    if (row) {
      const twilio = readTwilioConfig();
      if (!twilio) return errorResponse(500, "not_configured", "Calling isn't configured on the server.");
      try {
        await removeCallerIdFromTwilio(twilio, row.phone_e164, row.twilio_caller_id_sid);
      } catch (error) {
        // Stop here: deleting the account without this would strand the
        // number on Twilio's list with nothing left pointing at it.
        console.error(`${TRACE}: Twilio delete failed: ${error instanceof Error ? error.message : "unknown"}`);
        return errorResponse(502, "twilio_error", "Couldn't remove your caller ID from Twilio. Try again.");
      }
    }

    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) {
      console.error(`${TRACE}: deleteUser failed: ${error.message}`);
      return errorResponse(500, "server_error", "Couldn't delete your account. Try again.");
    }
    console.log(`${TRACE}: deleted user=${userId}`);
    return Response.json({ deleted: true });
  }),
};
