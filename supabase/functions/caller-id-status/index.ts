import { withSupabase } from "npm:@supabase/server@^1";
import { E164, signedUrlsFor, twilioAuthToken } from "../_shared/env.ts";
import { findOutgoingCallerId, readTwilioConfig } from "../_shared/twilio.ts";
import { isValidTwilioSignature } from "../_shared/twilioSignature.ts";

/**
 * Twilio's report on a verification call: the StatusCallback given when
 * caller-id-start asked for it.
 *
 * Public, so anything that fails the X-Twilio-Signature check is refused
 * before the body is acted on. Success marks the row verified; anything else
 * marks it failed. Only a pending row changes, so a late or replayed report
 * can't undo a later state.
 */

const TRACE = "[trace] caller-id-status";

export default {
  fetch: withSupabase({ auth: "none", cors: "disabled" }, async (req, ctx) => {
    if (req.method !== "POST") return new Response(null, { status: 405 });

    const authToken = twilioAuthToken();
    if (!authToken) {
      console.error(`${TRACE}: TWILIO_AUTH_TOKEN is not set; refusing unverifiable webhook`);
      return new Response(null, { status: 500 });
    }

    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return new Response(null, { status: 400 });
    }
    const fields = [...form.entries()].map(([key, value]) => [key, String(value)] as [string, string]);
    const valid = await isValidTwilioSignature({
      authToken,
      signature: req.headers.get("x-twilio-signature"),
      urls: signedUrlsFor("caller-id-status", req),
      form: fields,
    });
    if (!valid) {
      console.error(`${TRACE}: signature check failed`);
      return new Response(null, { status: 403 });
    }

    const status = String(form.get("VerificationStatus") ?? "").toLowerCase();
    const phone = String(form.get("To") ?? form.get("PhoneNumber") ?? "").trim();
    if (!E164.test(phone)) {
      console.error(`${TRACE}: no E.164 number in report`);
      return new Response(null, { status: 200 });
    }

    const admin = ctx.supabaseAdmin;
    if (status === "success") {
      let sid = String(form.get("OutgoingCallerIdSid") ?? "").trim() || null;
      if (!sid) {
        // Not every report carries the SID; Twilio's list has it.
        const twilio = readTwilioConfig();
        sid = twilio ? ((await findOutgoingCallerId(twilio, phone).catch(() => null))?.sid ?? null) : null;
      }
      await admin
        .from("user_caller_ids")
        .update({ status: "verified", twilio_caller_id_sid: sid, verified_at: new Date().toISOString() })
        .eq("phone_e164", phone)
        .eq("status", "pending");
      console.log(`${TRACE}: verified`);
    } else {
      await admin.from("user_caller_ids").update({ status: "failed" }).eq("phone_e164", phone).eq("status", "pending");
      console.log(`${TRACE}: failed status=${status || "-"}`);
    }
    return new Response(null, { status: 200 });
  }),
};
