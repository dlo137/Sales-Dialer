import { withSupabase } from "npm:@supabase/server@^1";
import { errorResponse } from "../_shared/env.ts";
import { childCalls, readTwilioConfig } from "../_shared/twilio.ts";

/**
 * After a call, what it showed and how Twilio attested it, for the app's call
 * diagnostics.
 *
 * Takes the call SID the app holds (the leg from the app to Twilio). Only the
 * user who placed that call can read it: the recorded report is read under
 * their own row-level security, and Twilio's Call resource is only fetched
 * once that report proves the call is theirs.
 */
export default {
  fetch: withSupabase({ auth: "user", cors: "default" }, async (req, ctx) => {
    if (req.method !== "POST") return errorResponse(405, "method_not_allowed", "Use POST.");
    let body: { callSid?: unknown };
    try {
      body = await req.json();
    } catch {
      return errorResponse(400, "bad_request", "Send JSON with a callSid.");
    }
    const parent = typeof body.callSid === "string" && /^CA[0-9a-f]{32}$/i.test(body.callSid) ? body.callSid : null;
    if (!parent) return errorResponse(400, "bad_request", "Send a Twilio call SID.");

    const { data: report } = await ctx.supabase
      .from("call_attestations")
      .select("call_sid, caller_id, caller_id_kind, stir_status, call_status")
      .eq("parent_call_sid", parent)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<{
        call_sid: string;
        caller_id: string | null;
        caller_id_kind: string | null;
        stir_status: string | null;
        call_status: string | null;
      }>();
    if (!report) return errorResponse(404, "not_found", "No report for that call yet.");

    let stirVerstat: string | null = null;
    const twilio = readTwilioConfig();
    if (twilio) {
      const leg = (await childCalls(twilio, parent).catch(() => [])).find((call) => call.sid === report.call_sid);
      stirVerstat = leg?.stir_verstat || null;
    }

    return Response.json({
      callerId: report.caller_id,
      callerIdKind: report.caller_id_kind,
      stirStatus: report.stir_status,
      stirVerstat,
      callStatus: report.call_status,
    });
  }),
};
