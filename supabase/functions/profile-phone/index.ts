import { withSupabase } from "npm:@supabase/server@^1";
import { rowAfterPhoneChange, type CallerIdRow } from "../_shared/callerIdRules.ts";
import { defaultRegion, errorResponse } from "../_shared/env.ts";
import { normalizeE164 } from "../_shared/phone.ts";
import { readTwilioConfig, removeCallerIdFromTwilio } from "../_shared/twilio.ts";

/**
 * Set or change the signed-in user's profile phone number.
 *
 * The one place a number comes from the app, and the one place the profile
 * number changes. That is why re-verification is handled here rather than in
 * a database trigger: dropping the old caller ID means a call to Twilio's API,
 * which a trigger can't make without putting Twilio secrets in the database.
 *
 * When the number changes, the old caller ID is deleted from Twilio and its
 * row removed, so the next call needs the new number verified first.
 */

const TRACE = "[trace] profile-phone";

export default {
  fetch: withSupabase({ auth: "user", cors: "default" }, async (req, ctx) => {
    if (req.method !== "POST") return errorResponse(405, "method_not_allowed", "Use POST.");
    const userId = ctx.userClaims?.id;
    if (!userId) return errorResponse(401, "unauthorized", "Sign in first.");

    let body: { phone?: unknown; region?: unknown };
    try {
      body = await req.json();
    } catch {
      return errorResponse(400, "bad_request", "Send JSON with a phone number.");
    }
    const region = typeof body.region === "string" ? body.region : defaultRegion();
    const phone = normalizeE164(body.phone, region);
    if (!phone) return errorResponse(400, "invalid_phone", "That isn't a valid phone number.");

    const admin = ctx.supabaseAdmin;
    // The profile is created at sign-up (guest1, guest2, … by a trigger), so
    // this updates it. Not an upsert: Postgres evaluates column defaults even
    // when an upsert ends up updating, and the guest-name default would use up
    // a number on every save. Inserting is only a fallback for a user whose
    // profile is missing, and that insert takes the next guest name.
    const { data: updated, error: updateError } = await admin
      .from("profiles")
      .update({ phone_e164: phone })
      .eq("id", userId)
      .select("id");
    let saveError = updateError;
    if (!saveError && (updated?.length ?? 0) === 0) {
      ({ error: saveError } = await admin.from("profiles").insert({ id: userId, phone_e164: phone }));
    }
    if (saveError) {
      console.error(`${TRACE}: profile save failed: ${saveError.message}`);
      return errorResponse(500, "server_error", "Couldn't save your number.");
    }

    const { data: row } = await admin
      .from("user_caller_ids")
      .select("user_id, phone_e164, status, twilio_caller_id_sid")
      .eq("user_id", userId)
      .maybeSingle<CallerIdRow>();

    if (rowAfterPhoneChange(row, phone) === "remove" && row) {
      const twilio = readTwilioConfig();
      // Only a verified number is on Twilio's list; a pending one may be, if
      // its webhook was missed, so the list is checked either way.
      if (twilio) {
        try {
          await removeCallerIdFromTwilio(twilio, row.phone_e164, row.twilio_caller_id_sid);
        } catch (error) {
          // The row still goes: the voice webhook never uses a number that no
          // longer matches the profile, so a leftover Twilio entry can't be used.
          console.error(`${TRACE}: Twilio delete failed: ${error instanceof Error ? error.message : "unknown"}`);
        }
      }
      await admin.from("user_caller_ids").delete().eq("user_id", userId);
      console.log(`${TRACE}: number changed, caller ID reset for user=${userId}`);
    }

    const { data: current } = await admin
      .from("user_caller_ids")
      .select("status")
      .eq("user_id", userId)
      .maybeSingle<{ status: string }>();
    return Response.json({ phoneE164: phone, callerIdStatus: current?.status ?? "none" });
  }),
};
