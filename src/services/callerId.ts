import { FunctionsHttpError } from "@supabase/supabase-js";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { callAttempts } from "@/db/schema";
import { recordCallStep } from "@/lib/calling/diagnostics";
import {
  clearCallerIdState,
  getSyncedPhone,
  setCallerIdState,
  setSyncedPhone,
  type CallerIdFallback,
  type CallerIdStatus,
} from "@/lib/callerId/state";
import { getDefaultPhoneRegion } from "@/lib/phone";
import { ensureSession, getSupabase, isSupabaseConfigured, signOut } from "@/lib/supabase";
import { forgetAccount, getRegisteredPhone, registerPhone } from "@/services/account";
import { clearTwilioToken } from "@/services/twilio";

/**
 * The user's caller ID, through the Edge Functions.
 *
 * The profile number is typed on the phone and saved on the server
 * (profile-phone); verification runs on the server (caller-id-start) and
 * Twilio's webhook; this keeps the local cache in step so screens can show the
 * state and stop a call before it would be refused.
 */

export type FunctionFailure = { ok: false; code: string; message: string };
type FunctionResult<T> = { ok: true; data: T } | FunctionFailure;

const OFFLINE: FunctionFailure = {
  ok: false,
  code: "network",
  message: "Couldn't reach the server. Check your connection and try again.",
};

async function callFunction<T>(name: string, body: Record<string, unknown> = {}): Promise<FunctionResult<T>> {
  if (!isSupabaseConfigured()) return { ok: false, code: "not_configured", message: "The server isn't configured." };
  try {
    await ensureSession();
    const { data, error } = await getSupabase().functions.invoke<T>(name, { method: "POST", body });
    if (!error) return data ? { ok: true, data } : { ok: false, code: "empty", message: "The server sent nothing back." };
    if (error instanceof FunctionsHttpError) {
      const detail = (await (error.context as Response).json().catch(() => null)) as
        | { error?: string; message?: string }
        | null;
      return { ok: false, code: detail?.error ?? "server_error", message: detail?.message ?? "Something went wrong." };
    }
    return OFFLINE;
  } catch {
    return OFFLINE;
  }
}

/* ---------------------------------------------------- profile phone --- */

/**
 * Save the user's number: on the phone at once, then on the server. A new
 * number means a new caller ID, so the cached status is dropped right away.
 */
export async function savePhone(e164: string): Promise<FunctionResult<{ phoneE164: string }>> {
  const previous = getRegisteredPhone();
  registerPhone(e164);
  if (previous !== e164) setCallerIdState({ status: "none", phone: null });
  return syncProfilePhone();
}

/** Send the local number to the server if it hasn't been yet. */
export async function syncProfilePhone(): Promise<FunctionResult<{ phoneE164: string }>> {
  const phone = getRegisteredPhone();
  if (!phone) return { ok: false, code: "no_profile_phone", message: "Add your phone number first." };
  const result = await callFunction<{ phoneE164: string; callerIdStatus: CallerIdStatus }>("profile-phone", {
    phone,
    region: getDefaultPhoneRegion(),
  });
  if (!result.ok) return result;
  setSyncedPhone(result.data.phoneE164);
  return result;
}

/* -------------------------------------------------------- caller ID --- */

export type CallerIdInfo = {
  status: CallerIdStatus;
  phoneE164: string | null;
  fallback: CallerIdFallback;
};

/** Ask the server, and cache the answer. Unreachable leaves the cache alone. */
export async function refreshCallerId(): Promise<FunctionResult<CallerIdInfo>> {
  const result = await callFunction<CallerIdInfo>("caller-id");
  if (result.ok) {
    setCallerIdState({ status: result.data.status, phone: result.data.phoneE164, fallback: result.data.fallback });
  }
  return result;
}

/** At launch and on return to the app: push an unsent number, then refresh. */
export async function syncCallerIdInBackground(): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const phone = getRegisteredPhone();
  if (phone && getSyncedPhone() !== phone) {
    const synced = await syncProfilePhone();
    if (!synced.ok) return;
  }
  await refreshCallerId();
}

export type VerificationStarted =
  | { ok: true; status: "pending"; phoneE164: string; validationCode: string; callDelaySeconds: number }
  | { ok: true; status: "verified"; phoneE164: string };

/**
 * Ask Twilio to call the profile number. Returns the code to type on the
 * keypad, or "verified" when there's nothing left to do.
 */
export async function startCallerIdVerification(): Promise<VerificationStarted | FunctionFailure> {
  const phone = getRegisteredPhone();
  if (!phone) return { ok: false, code: "no_profile_phone", message: "Add your phone number first." };
  if (getSyncedPhone() !== phone) {
    const synced = await syncProfilePhone();
    if (!synced.ok) return synced;
  }

  const result = await callFunction<
    | { status: "pending"; phoneE164: string; validationCode: string; callDelaySeconds: number }
    | { status: "verified"; phoneE164: string }
  >("caller-id-start");
  if (!result.ok) {
    if (result.code === "no_profile_phone") setSyncedPhone(null);
    return result;
  }
  setCallerIdState({ status: result.data.status, phone: result.data.phoneE164 });
  return { ok: true, ...result.data };
}

/* ------------------------------------------------------- diagnostics --- */

type CallReport = {
  callerId: string | null;
  callerIdKind: "own" | "shared" | null;
  stirStatus: string | null;
  stirVerstat: string | null;
};

/**
 * After an in-app call ends: which number it showed and how Twilio attested
 * it, onto the attempt row and into the call diagnostics. Twilio's report can
 * land a little after the app sees the hang-up, so it is asked a few times.
 */
export async function captureCallReport(attemptId: number, callSid: string): Promise<void> {
  if (!isSupabaseConfigured()) return;
  for (const wait of [2000, 4000, 8000]) {
    await new Promise((resolve) => setTimeout(resolve, wait));
    const result = await callFunction<CallReport>("call-info", { callSid });
    if (!result.ok) {
      if (result.code === "not_found") continue;
      return;
    }
    const report = result.data;
    try {
      getDb()
        .update(callAttempts)
        .set({
          callerId: report.callerId,
          callerIdKind: report.callerIdKind,
          stirStatus: report.stirStatus ?? report.stirVerstat,
        })
        .where(eq(callAttempts.id, attemptId))
        .run();
    } catch {
      // A display nicety: the call itself is already recorded.
    }
    recordCallStep("caller id", {
      callerId: report.callerId,
      kind: report.callerIdKind,
      stirStatus: report.stirStatus,
      stirVerstat: report.stirVerstat,
    });
    return;
  }
}

/* --------------------------------------------------------- account --- */

/**
 * Delete the account on the server (its caller ID comes off Twilio there),
 * then forget it here. The phone is asked for again, under a new account.
 */
export async function deleteAccount(): Promise<{ ok: true } | FunctionFailure> {
  const result = await callFunction<{ deleted: boolean }>("account-delete");
  if (!result.ok) return result;
  await signOut();
  clearTwilioToken();
  clearCallerIdState();
  forgetAccount();
  return { ok: true };
}

