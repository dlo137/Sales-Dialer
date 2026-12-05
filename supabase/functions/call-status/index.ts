import { withSupabase } from "npm:@supabase/server@^1";
import { userIdFromClient } from "../_shared/callerIdRules.ts";
import { signedUrlsFor, twilioAuthToken } from "../_shared/env.ts";
import { isValidTwilioSignature } from "../_shared/twilioSignature.ts";

/**
 * Status reports for the leg twilio-voice dials out to the lead.
 *
 * Records which caller ID the call showed and the SHAKEN/STIR attestation
 * Twilio gave it (`StirStatus`: A, B or C), so pickup can be compared between
 * users' own numbers and the shared one. twilio-voice puts the user and the
 * caller ID in this URL's query; the signature covers the query, so neither
 * can be forged.
 */

const TRACE = "[trace] call-status";

export default {
  fetch: withSupabase({ auth: "none", cors: "disabled" }, async (req, ctx) => {
    if (req.method !== "POST") return new Response(null, { status: 405 });
    const authToken = twilioAuthToken();
    if (!authToken) return new Response(null, { status: 500 });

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
      urls: signedUrlsFor("call-status", req),
      form: fields,
    });
    if (!valid) {
      console.error(`${TRACE}: signature check failed`);
      return new Response(null, { status: 403 });
    }

    const query = new URL(req.url).searchParams;
    const callSid = String(form.get("CallSid") ?? "");
    if (!callSid) return new Response(null, { status: 200 });

    const stir = String(form.get("StirStatus") ?? "").trim() || null;
    const kind = query.get("kind");
    const row: Record<string, string | null> = {
      call_sid: callSid,
      parent_call_sid: String(form.get("ParentCallSid") ?? "") || null,
      user_id: userIdFromClient(`client:${query.get("uid") ?? ""}`),
      caller_id: query.get("callerId"),
      caller_id_kind: kind === "own" || kind === "shared" ? kind : null,
      call_status: String(form.get("CallStatus") ?? "") || null,
    };
    // A later event without the attestation mustn't wipe an earlier one.
    if (stir) row.stir_status = stir;

    const { error } = await ctx.supabaseAdmin.from("call_attestations").upsert(row, { onConflict: "call_sid" });
    if (error) console.error(`${TRACE}: upsert failed: ${error.message}`);
    return new Response(null, { status: 200 });
  }),
};
