import { withSupabase } from "npm:@supabase/server@^1";

/**
 * The TwiML endpoint Twilio fetches when the mobile SDK starts a call.
 *
 * Flow: the app calls `voice.connect(token, { params: { To } })` -> Twilio
 * receives the call from the device -> Twilio POSTs here -> this returns the
 * TwiML that bridges the device to the destination number.
 *
 * This is the Voice Request URL of the TwiML App whose SID is baked into the
 * access token, so it is only reachable in that flow. It is nonetheless
 * unauthenticated (Twilio sends no Supabase credential), which is why it does
 * nothing but echo back a `<Dial>` for a number it has validated: it holds no
 * secrets, touches no database, and cannot itself place a call.
 */

/**
 * Prefix on every trace line, matching the token function's, so one call can be
 * followed across both in the log stream.
 *
 * Twilio sends no Supabase credential and this endpoint holds no secrets, so
 * what is printed is Twilio's own request metadata: the Call SID, which is what
 * ties these lines to Twilio's own call log, plus the numbers involved.
 */
const TRACE = "[trace] twilio-voice";

/**
 * Twilio's request fields that are safe and useful to print.
 *
 * `To` is a lead's phone number, so these lines put customer numbers in the log
 * stream. That is the point here — confirming the right number arrives — but it
 * is why this is tracing rather than permanent logging.
 */
const TRACED_FIELDS = ["CallSid", "AccountSid", "ApplicationSid", "From", "To", "Direction"] as const;

/**
 * How long the far end is allowed to ring before Twilio gives up.
 *
 * The app sends its Ring duration setting as `RingSeconds`. Ending the dial
 * here stops the attempt at the carrier — the call genuinely stops rather than
 * the app merely looking away from it. Twilio's floor is 5s; the app hangs up
 * on its own for anything shorter. 25s is used when the app sends nothing.
 */
const DEFAULT_RING_SECONDS = 25;
const MIN_RING_SECONDS = 5;
const MAX_RING_SECONDS = 45;

function findRingSeconds(form: FormData): number {
  const n = Math.round(Number(form.get("RingSeconds")));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_RING_SECONDS;
  return Math.min(MAX_RING_SECONDS, Math.max(MIN_RING_SECONDS, n));
}

/**
 * Ringback Twilio generates, if any.
 *
 * Off by default: the app plays its own ringback from the moment CALL is
 * pressed, which also covers the gap before the call reaches a carrier. Two
 * ringbacks at once is worse than either alone, so Twilio only adds one when
 * asked.
 *
 * Set the TWILIO_RINGTONE secret to a country code (`us`, `gb`, ...) to bring
 * Twilio's back — no redeploy needed — if the app's own does not come through
 * the call's audio session.
 */
const RING_TONE = Deno.env.get("TWILIO_RINGTONE")?.trim() || null;

/** E.164: a leading +, a non-zero country digit, then 7-14 more digits. */
const E164 = /^\+[1-9]\d{7,14}$/;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function twiml(body: string, status = 200): Response {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<Response>${body}</Response>`, {
    status,
    headers: { "content-type": "text/xml; charset=utf-8" },
  });
}

/** Spoken rejection, so a misconfigured call fails audibly instead of silently. */
function reject(message: string, status: number): Response {
  return twiml(`<Say>${escapeXml(message)}</Say><Hangup/>`, status);
}

/**
 * Pull the destination out of the request.
 *
 * Twilio sends its own `To` for client-originated calls and it is empty, which
 * is exactly what broke this: a custom parameter also named `To` was replaced
 * by the empty reserved one. The app now sends `Destination`, which collides
 * with nothing, and the first key holding a real number wins.
 */
function findDestination(form: FormData): string | null {
  // `Destination` first: `To` is a reserved Twilio parameter, and for a
  // client-originated call Twilio sends its own empty `To` that overwrites any
  // custom one. The reserved names stay in the list so a client still sending
  // only `To` — an older build — keeps working.
  for (const key of ["Destination", "destination", "To", "to"]) {
    const value = form.get(key);
    if (typeof value === "string" && E164.test(value.trim())) return value.trim();
  }
  return null;
}

export default {
  fetch: withSupabase(
    // Twilio is the only caller and it carries no Supabase credential.
    // `verify_jwt = false` in config.toml keeps the platform gate off to match.
    { auth: "none", cors: "disabled" },
    async (req: Request): Promise<Response> => {
      console.log(`${TRACE}: invoked method=${req.method}`);

      if (req.method !== "POST") {
        return reject("Method not allowed.", 405);
      }

      const callerId = Deno.env.get("TWILIO_CALLER_ID")?.trim();
      if (!callerId || !E164.test(callerId)) {
        console.error(`${TRACE}: TWILIO_CALLER_ID is missing or not E.164`);
        return reject("This dialer is not configured.", 500);
      }

      let form: FormData;
      try {
        form = await req.formData();
      } catch {
        return reject("Malformed request.", 400);
      }

      // Everything Twilio sent, so a missing or misnamed `To` is obvious.
      const traced = TRACED_FIELDS.map((field) => `${field}=${form.get(field) ?? "-"}`).join(" ");
      console.log(`${TRACE}: request ${traced}`);
      console.log(`${TRACE}: all keys=${[...form.keys()].join(",")}`);

      const destination = findDestination(form);
      if (!destination) {
        console.error(`${TRACE}: no valid E.164 destination in request`);
        return reject("No valid destination number was supplied.", 400);
      }
      console.log(`${TRACE}: destination resolved to=${destination} callerId=${callerId}`);

      // `answerOnBridge` keeps the parent call unanswered until the far end
      // picks up, so the caller hears ringing rather than silence and billing
      // starts on a real answer.
      const ringSeconds = findRingSeconds(form);
      const ringTone = RING_TONE ? ` ringTone="${escapeXml(RING_TONE)}"` : "";
      const response = twiml(
        `<Dial answerOnBridge="true" timeout="${ringSeconds}"${ringTone}` +
          ` callerId="${escapeXml(callerId)}">` +
          `<Number>${escapeXml(destination)}</Number>` +
          `</Dial>`,
      );
      console.log(
        `${TRACE}: TwiML returned status=${response.status} dial=${destination}` +
          ` timeout=${ringSeconds}s ringTone=${RING_TONE ?? "app"}`,
      );
      return response;
    },
  ),
};
