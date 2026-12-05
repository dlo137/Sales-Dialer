/**
 * The few Twilio REST calls the caller-ID functions make, over plain fetch.
 *
 * Authenticated with the same API key the token function signs with, so no
 * new credential is needed for these. Only the webhook signature check needs
 * the account Auth Token (TWILIO_AUTH_TOKEN).
 *
 * Nothing here logs a validation code, a key or a token.
 */

const API = "https://api.twilio.com/2010-04-01";

export type TwilioConfig = { accountSid: string; keySid: string; keySecret: string };

export function readTwilioConfig(): TwilioConfig | null {
  const accountSid = Deno.env.get("TWILIO_ACCOUNT_SID")?.trim();
  const keySid = Deno.env.get("TWILIO_API_KEY_SID")?.trim();
  const keySecret = Deno.env.get("TWILIO_API_KEY_SECRET")?.trim();
  return accountSid && keySid && keySecret ? { accountSid, keySid, keySecret } : null;
}

export class TwilioApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: number | null,
    message: string,
  ) {
    super(message);
    this.name = "TwilioApiError";
  }
}

async function request<T>(
  config: TwilioConfig,
  method: "GET" | "POST" | "DELETE",
  path: string,
  form?: Record<string, string>,
): Promise<T | null> {
  const response = await fetch(`${API}/Accounts/${config.accountSid}${path}`, {
    method,
    headers: {
      authorization: `Basic ${btoa(`${config.keySid}:${config.keySecret}`)}`,
      ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    body: form ? new URLSearchParams(form) : undefined,
  });
  if (response.status === 204) return null;
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = (body ?? {}) as { code?: number; message?: string };
    throw new TwilioApiError(response.status, detail.code ?? null, detail.message ?? `Twilio returned ${response.status}`);
  }
  return body as T;
}

/* ------------------------------------------------- outgoing caller IDs --- */

type OutgoingCallerId = { sid: string; phone_number: string; friendly_name: string };

/** Twilio's verified-caller-ID entry for a number on this account, if any. */
export async function findOutgoingCallerId(config: TwilioConfig, phone: string): Promise<OutgoingCallerId | null> {
  const page = await request<{ outgoing_caller_ids: OutgoingCallerId[] }>(
    config,
    "GET",
    `/OutgoingCallerIds.json?PhoneNumber=${encodeURIComponent(phone)}&PageSize=20`,
  );
  return page?.outgoing_caller_ids.find((entry) => entry.phone_number === phone) ?? null;
}

/** Remove a verified caller ID. Already gone counts as done. */
export async function deleteOutgoingCallerId(config: TwilioConfig, sid: string): Promise<void> {
  try {
    await request(config, "DELETE", `/OutgoingCallerIds/${encodeURIComponent(sid)}.json`);
  } catch (error) {
    if (error instanceof TwilioApiError && error.status === 404) return;
    throw error;
  }
}

/** Remove whatever Twilio has verified for this number. */
export async function removeCallerIdFromTwilio(config: TwilioConfig, phone: string, knownSid?: string | null): Promise<void> {
  if (knownSid) await deleteOutgoingCallerId(config, knownSid);
  const listed = await findOutgoingCallerId(config, phone);
  if (listed) await deleteOutgoingCallerId(config, listed.sid);
}

/**
 * Ask Twilio to call the number. Whoever answers types the returned code on
 * the keypad, and Twilio reports the result to `statusCallback`.
 */
export async function createValidationRequest(
  config: TwilioConfig,
  params: { phone: string; friendlyName: string; statusCallback: string; callDelaySeconds: number },
): Promise<{ validationCode: string; callSid: string | null }> {
  const body = await request<{ validation_code: string | number; call_sid?: string }>(
    config,
    "POST",
    "/OutgoingCallerIds.json",
    {
      PhoneNumber: params.phone,
      FriendlyName: params.friendlyName,
      CallDelay: String(params.callDelaySeconds),
      StatusCallback: params.statusCallback,
      StatusCallbackMethod: "POST",
    },
  );
  if (!body?.validation_code) throw new TwilioApiError(502, null, "Twilio returned no validation code");
  return { validationCode: String(body.validation_code), callSid: body.call_sid ?? null };
}

/* ---------------------------------------------------------------- calls --- */

type CallResource = {
  sid: string;
  parent_call_sid: string | null;
  from: string;
  to: string;
  status: string;
  direction: string;
  stir_verstat?: string | null;
};

export async function getCall(config: TwilioConfig, sid: string): Promise<CallResource | null> {
  try {
    return await request<CallResource>(config, "GET", `/Calls/${encodeURIComponent(sid)}.json`);
  } catch (error) {
    if (error instanceof TwilioApiError && error.status === 404) return null;
    throw error;
  }
}

/** The legs a call dialed out to: for an app call, the one to the lead. */
export async function childCalls(config: TwilioConfig, parentSid: string): Promise<CallResource[]> {
  const page = await request<{ calls: CallResource[] }>(
    config,
    "GET",
    `/Calls.json?ParentCallSid=${encodeURIComponent(parentSid)}&PageSize=5`,
  );
  return page?.calls ?? [];
}
