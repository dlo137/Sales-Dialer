import { FunctionsHttpError } from "@supabase/supabase-js";
import { clearCallerIdState } from "@/lib/callerId/state";
import { ensureSession, getSupabase, isSupabaseConfigured, signOut } from "@/lib/supabase";
import { clearTwilioToken } from "@/services/twilio";

/** Calling the Edge Functions as the signed-in user, with errors the app can show. */

export type FunctionFailure = { ok: false; code: string; message: string };
export type FunctionResult<T> = { ok: true; data: T } | FunctionFailure;

const OFFLINE: FunctionFailure = {
  ok: false,
  code: "network",
  message: "Couldn't reach the server. Check your connection and try again.",
};

/* ---------------------------------------------------- stale session --- */

/*
 * The saved session can outlive its user: deleting the user on the server
 * (from the dashboard, or a database reset) leaves the phone holding a token
 * that still verifies until it expires, for a user that no longer exists.
 * Every write then fails (the profile can't point at a missing user). The
 * phone can't get that account back, so it starts a new anonymous one and
 * sends its number again.
 */

/** Whether Supabase says the session's user is gone. Null when it couldn't be asked. */
async function sessionUserIsGone(): Promise<boolean | null> {
  try {
    const { error } = await getSupabase().auth.getUser();
    if (!error) return false;
    if (error.code === "user_not_found") return true;
    if (error.status === 403 && /does not exist/i.test(error.message)) return true;
    // Offline, rate limited, …: no answer either way.
    return error.status === undefined || error.status >= 500 ? null : false;
  } catch {
    return null;
  }
}

/** A new anonymous account in place of the missing one. The local number is kept and re-sent. */
async function replaceSession(): Promise<void> {
  await signOut();
  clearTwilioToken();
  // Includes the "already sent" marker, so the number goes to the new profile.
  clearCallerIdState();
  await ensureSession();
}

/** Checked once per launch, as soon as anything talks to the server. */
let sessionChecked = false;

async function ensureLiveSession(): Promise<void> {
  await ensureSession();
  if (sessionChecked) return;
  const gone = await sessionUserIsGone();
  if (gone) await replaceSession();
  // Only a definite answer counts; offline, it is asked again next call.
  if (gone !== null) sessionChecked = true;
}

/* ------------------------------------------------------------- call --- */

async function invoke<T>(name: string, body: Record<string, unknown>): Promise<FunctionResult<T>> {
  const { data, error } = await getSupabase().functions.invoke<T>(name, { method: "POST", body });
  if (!error) return data ? { ok: true, data } : { ok: false, code: "empty", message: "The server sent nothing back." };
  if (error instanceof FunctionsHttpError) {
    const detail = (await (error.context as Response).json().catch(() => null)) as
      | { error?: string; message?: string }
      | null;
    return { ok: false, code: detail?.error ?? "server_error", message: detail?.message ?? "Something went wrong." };
  }
  return OFFLINE;
}

export async function callFunction<T>(
  name: string,
  body: Record<string, unknown> = {},
): Promise<FunctionResult<T>> {
  if (!isSupabaseConfigured()) return { ok: false, code: "not_configured", message: "The server isn't configured." };
  try {
    await ensureLiveSession();
    const result = await invoke<T>(name, body);
    if (result.ok || result.code === "network") return result;
    // A server refusal can mean the user was deleted mid-launch: check, and
    // if so try once more as the new account.
    if ((await sessionUserIsGone()) !== true) return result;
    await replaceSession();
    return await invoke<T>(name, body);
  } catch {
    return OFFLINE;
  }
}
