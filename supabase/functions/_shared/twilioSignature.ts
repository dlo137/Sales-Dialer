/**
 * Twilio webhook signatures (the `X-Twilio-Signature` header).
 *
 * Twilio signs a form POST by taking the full URL it called, appending every
 * POST parameter as key + value with the keys sorted, and computing a
 * base64 HMAC-SHA1 of that string with the account's Auth Token.
 * https://www.twilio.com/docs/usage/security#validating-requests
 *
 * Web Crypto only, so it runs unchanged in Deno and in the Node tests.
 */

export function signaturePayload(url: string, params: Iterable<[string, string]>): string {
  const pairs = [...params].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return url + pairs.map(([key, value]) => key + value).join("");
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function computeTwilioSignature(
  authToken: string,
  url: string,
  params: Iterable<[string, string]>,
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(authToken),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(signaturePayload(url, params)));
  return toBase64(new Uint8Array(mac));
}

/** Compares every byte, so the time taken says nothing about where they differ. */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * True when the signature matches one of the URLs Twilio may have signed.
 *
 * Several URLs are accepted because the function can't see its own public URL
 * (it runs behind a proxy): the caller passes the public URL with and without
 * a trailing slash, as configured in Twilio.
 */
export async function isValidTwilioSignature(params: {
  authToken: string;
  signature: string | null;
  urls: readonly string[];
  form: Iterable<[string, string]>;
}): Promise<boolean> {
  const { authToken, signature, urls } = params;
  if (!authToken || !signature) return false;
  const form = [...params.form];
  for (const url of urls) {
    if (constantTimeEqual(await computeTwilioSignature(authToken, url, form), signature)) return true;
  }
  return false;
}
