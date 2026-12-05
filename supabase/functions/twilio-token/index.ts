import { withSupabase } from "npm:@supabase/server@^1";

/**
 * Mints a short-lived Twilio Voice Access Token for the mobile app.
 *
 * This function exists so the Twilio API key secret never has to. The app is a
 * public client — anything shipped in its bundle is readable by anyone holding
 * the app — so the credentials that can place billable calls live only here,
 * as Edge Function secrets, and the app receives a token that expires in an
 * hour and grants nothing but "start an outgoing call through this TwiML app".
 *
 * The token is a plain JWT (HS256) signed with the API key secret. It is built
 * by hand with Web Crypto rather than pulled from Twilio's Node helper library:
 * the structure is a dozen lines, and it keeps a Node-oriented dependency out
 * of the Deno runtime.
 */

/**
 * Prefix on every trace line, so one call can be followed through the logs.
 *
 * What is safe to print: resource SIDs, which are identifiers rather than
 * credentials, and the identity the grant is issued to. What is never printed:
 * the API key secret, the signed token, or any Supabase key.
 */
const TRACE = "[trace] twilio-token";

/** Tokens are cheap to mint, so they are kept short-lived. */
const TOKEN_TTL_SECONDS = 60 * 60;

/** The identity every build used before sign-in; see the auth note below. */
const LEGACY_IDENTITY = "dialer-dev-user";

const REQUIRED_VARS = [
  "TWILIO_ACCOUNT_SID",
  "TWILIO_API_KEY_SID",
  "TWILIO_API_KEY_SECRET",
  "TWILIO_TWIML_APP_SID",
] as const;

type TwilioConfig = Record<(typeof REQUIRED_VARS)[number], string>;

function readConfig(): { ok: true; config: TwilioConfig } | { ok: false; missing: string[] } {
  const found: Record<string, string> = {};
  const missing: string[] = [];

  for (const name of REQUIRED_VARS) {
    const value = Deno.env.get(name)?.trim();
    if (value) found[name] = value;
    else missing.push(name);
  }

  return missing.length > 0
    ? { ok: false, missing }
    : { ok: true, config: found as TwilioConfig };
}

/** Base64url, the JWT flavour: no padding, URL-safe alphabet. */
function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function encodeSegment(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

/**
 * Build a Twilio Access Token carrying a Voice grant.
 *
 * Shape is fixed by Twilio: `cty` marks it as a first-party access token, `iss`
 * is the API key doing the signing, and `sub` is the account being accessed.
 * The voice grant is outgoing-only — this app never receives calls, so no
 * `incoming.allow` is granted and no push credential is referenced.
 */
async function mintAccessToken(config: TwilioConfig, identity: string): Promise<string> {
  const issuedAt = Math.floor(Date.now() / 1000);

  const header = { typ: "JWT", alg: "HS256", cty: "twilio-fpa;v=1" };
  const payload = {
    jti: `${config.TWILIO_API_KEY_SID}-${issuedAt}-${crypto.randomUUID()}`,
    iss: config.TWILIO_API_KEY_SID,
    sub: config.TWILIO_ACCOUNT_SID,
    nbf: issuedAt,
    exp: issuedAt + TOKEN_TTL_SECONDS,
    grants: {
      identity,
      voice: {
        outgoing: { application_sid: config.TWILIO_TWIML_APP_SID },
      },
    },
  };

  const signingInput = `${encodeSegment(header)}.${encodeSegment(payload)}`;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(config.TWILIO_API_KEY_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signingInput));

  return `${signingInput}.${base64Url(new Uint8Array(signature))}`;
}

export default {
  fetch: withSupabase(
    // A signed-in (anonymous) user: the identity in the grant is their
    // Supabase user id, which is how twilio-voice finds their caller ID
    // (Twilio sends it back as `From: client:<identity>`).
    //
    // `publishable` keeps builds from before sign-in calling, under the old
    // shared identity. twilio-voice can't tie those calls to a user, so they
    // only go through with CALLER_ID_FALLBACK=shared. Drop it once every
    // installed build signs in.
    { auth: ["user", "publishable"], cors: "default" },
    async (req, ctx): Promise<Response> => {
      console.log(`${TRACE}: invoked method=${req.method}`);

      if (req.method !== "POST") {
        return Response.json({ error: "method_not_allowed" }, { status: 405 });
      }

      const result = readConfig();
      if (!result.ok) {
        // Names only — never the values.
        console.error(`twilio-token: missing secrets: ${result.missing.join(", ")}`);
        return Response.json(
          { error: "not_configured", message: "Twilio is not configured on the server." },
          { status: 500 },
        );
      }

      const identity = ctx.userClaims?.id ?? LEGACY_IDENTITY;

      // The TwiML App SID is the link between this token and the Voice URL
      // Twilio will fetch. If calls never reach twilio-voice, this is the first
      // thing to compare against the Twilio Console.
      console.log(
        `${TRACE}: config ok twimlAppSid=${result.config.TWILIO_TWIML_APP_SID}` +
          ` accountSid=${result.config.TWILIO_ACCOUNT_SID} identity=${identity}`,
      );

      try {
        const token = await mintAccessToken(result.config, identity);
        // Length only — never the token itself.
        console.log(
          `${TRACE}: token minted length=${token.length} expiresIn=${TOKEN_TTL_SECONDS}s`,
        );
        return Response.json({ token, identity, expiresIn: TOKEN_TTL_SECONDS });
      } catch (error) {
        // The message only; an access token or key material must never be logged.
        console.error(
          `twilio-token: mint failed: ${error instanceof Error ? error.message : "unknown error"}`,
        );
        return Response.json(
          { error: "token_generation_failed", message: "Could not create a Twilio token." },
          { status: 500 },
        );
      }
    },
  ),
};
