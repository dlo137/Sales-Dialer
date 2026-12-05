import { withSupabase } from "npm:@supabase/server@^1";
import { decideStart, type CallerIdRow } from "../_shared/callerIdRules.ts";
import { defaultRegion, errorResponse, functionUrl, sharedCallerId } from "../_shared/env.ts";
import { normalizeE164 } from "../_shared/phone.ts";
import {
  createValidationRequest,
  findOutgoingCallerId,
  readTwilioConfig,
  removeCallerIdFromTwilio,
  TwilioApiError,
} from "../_shared/twilio.ts";

/**
 * Start verifying the signed-in user's profile number as their caller ID.
 *
 * Takes no number: the profile's is read here, so a user can only ever verify
 * the number on their own profile. Twilio calls it about 10 seconds later;
 * whoever answers types the code this returns, and Twilio reports the result
 * to caller-id-status.
 *
 * The validation code goes back to the app and nowhere else: it is never
 * stored or logged.
 */

const TRACE = "[trace] caller-id-start";
const CALL_DELAY_SECONDS = 10;

export default {
  fetch: withSupabase({ auth: "user", cors: "default" }, async (req, ctx) => {
    if (req.method !== "POST") return errorResponse(405, "method_not_allowed", "Use POST.");
    const userId = ctx.userClaims?.id;
    if (!userId) return errorResponse(401, "unauthorized", "Sign in first.");

    const twilio = readTwilioConfig();
    if (!twilio) return errorResponse(500, "not_configured", "Calling isn't configured on the server.");
    const admin = ctx.supabaseAdmin;

    const { data: profile } = await admin
      .from("profiles")
      .select("phone_e164")
      .eq("id", userId)
      .maybeSingle<{ phone_e164: string | null }>();
    const phone = normalizeE164(profile?.phone_e164 ?? null, defaultRegion());

    const columns = "user_id, phone_e164, status, twilio_caller_id_sid";
    const { data: holder } = phone
      ? await admin.from("user_caller_ids").select(columns).eq("phone_e164", phone).maybeSingle<CallerIdRow>()
      : { data: null };

    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { data: attempts } = await admin
      .from("caller_id_attempts")
      .select("created_at")
      .eq("user_id", userId)
      .gte("created_at", hourAgo);

    let listed: Awaited<ReturnType<typeof findOutgoingCallerId>> = null;
    try {
      listed = phone ? await findOutgoingCallerId(twilio, phone) : null;
    } catch (error) {
      console.error(`${TRACE}: Twilio lookup failed: ${error instanceof Error ? error.message : "unknown"}`);
      return errorResponse(502, "twilio_error", "Couldn't reach Twilio. Try again.");
    }

    const decision = decideStart({
      userId,
      phone,
      sharedCallerId: sharedCallerId(),
      holder: holder ?? null,
      verifiedOnTwilio: listed !== null,
      attemptTimes: (attempts ?? []).map((row: { created_at: string }) => Date.parse(row.created_at)),
      now: Date.now(),
    });

    if (decision.kind === "reject") {
      const status = decision.code === "rate_limited" ? 429 : decision.code === "no_profile_phone" ? 400 : 409;
      return errorResponse(status, decision.code, decision.message);
    }

    if (decision.kind === "already_verified" && phone && listed) {
      await admin
        .from("user_caller_ids")
        .update({ status: "verified", twilio_caller_id_sid: listed.sid, verified_at: new Date().toISOString() })
        .eq("user_id", userId)
        .neq("status", "verified");
      return Response.json({ status: "verified", phoneE164: phone });
    }
    if (!phone) return errorResponse(400, "no_profile_phone", "Add your phone number first.");

    // Counted before Twilio is asked, so failures count too: each one may
    // still have rung someone's phone.
    await admin.from("caller_id_attempts").insert({ user_id: userId });

    if (decision.kind === "claim") {
      // Twilio won't verify a number it already lists, and the number can
      // only belong to one user. The other holder (often this same person on a
      // previous install) has to verify again to get it back.
      try {
        await removeCallerIdFromTwilio(twilio, phone, holder?.twilio_caller_id_sid);
      } catch (error) {
        console.error(`${TRACE}: Twilio delete failed: ${error instanceof Error ? error.message : "unknown"}`);
        return errorResponse(502, "twilio_error", "Couldn't reach Twilio. Try again.");
      }
      if (decision.fromUserId) {
        await admin.from("user_caller_ids").delete().eq("phone_e164", phone).neq("user_id", userId);
        console.log(`${TRACE}: number claimed from another user by user=${userId}`);
      }
    }

    let validationCode: string;
    try {
      ({ validationCode } = await createValidationRequest(twilio, {
        phone,
        friendlyName: userId,
        statusCallback: functionUrl("caller-id-status"),
        callDelaySeconds: CALL_DELAY_SECONDS,
      }));
    } catch (error) {
      const detail = error instanceof TwilioApiError ? `${error.code ?? error.status} ${error.message}` : "unknown";
      console.error(`${TRACE}: validation request failed: ${detail}`);
      await admin.from("user_caller_ids").upsert(
        { user_id: userId, phone_e164: phone, status: "failed", twilio_caller_id_sid: null, verified_at: null },
        { onConflict: "user_id" },
      );
      return errorResponse(502, "twilio_error", "Twilio couldn't start the verification call. Try again.");
    }

    const { error: upsertError } = await admin.from("user_caller_ids").upsert(
      { user_id: userId, phone_e164: phone, status: "pending", twilio_caller_id_sid: null, verified_at: null },
      { onConflict: "user_id" },
    );
    if (upsertError) {
      // The only conflict left is the number's uniqueness: someone took it in
      // the moments since it was checked.
      console.error(`${TRACE}: row upsert failed: ${upsertError.message}`);
      return errorResponse(409, "in_use", "That number was just registered by another account. Try again.");
    }

    console.log(`${TRACE}: verification started user=${userId}`);
    return Response.json({ status: "pending", phoneE164: phone, validationCode, callDelaySeconds: CALL_DELAY_SECONDS });
  }),
};
