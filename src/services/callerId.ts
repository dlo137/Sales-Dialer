import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { callAttempts } from "@/db/schema";
import { resetAnalytics, track } from "@/lib/analytics";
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
import { isSupabaseConfigured, signOut } from "@/lib/supabase";
import {
  forgetAccount,
  getRegisteredPhone,
  isRegistrationChecked,
  markRegistrationChecked,
  registerPhone,
  shouldRestoreFromServer,
} from "@/services/account";
import { callFunction, type FunctionFailure, type FunctionResult } from "@/services/serverFunctions";
import { clearTwilioToken } from "@/services/twilio";

/**
 * The user's caller ID, through the Edge Functions.
 *
 * The profile number is typed on the phone and saved on the server
 * (profile-phone); verification runs on the server (caller-id-start) and
 * Twilio's webhook; this keeps the local cache in step so screens can show the
 * state and stop a call before it would be refused.
 */

export type { FunctionFailure } from "@/services/serverFunctions";

/* ---------------------------------------------------- profile phone --- */

/**
 * Save the user's number: on the phone at once, then on the server. A new
 * number means a new caller ID, so the cached status is dropped right away.
 */
export async function savePhone(e164: string): Promise<FunctionResult<{ phoneE164: string }>> {
  const previous = getRegisteredPhone();
  registerPhone(e164);
  if (previous !== e164) setCallerIdState({ status: "none", phone: null });
  track("phone_registered", { changed_number: previous !== null && previous !== e164 });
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

/* ----------------------------------------------------- registration --- */

/** Long enough for a slow network; short enough that the sheet isn't held up for long. */
const REGISTRATION_TIMEOUT_MS = 6000;

let checkingRegistration: Promise<void> | null = null;

/**
 * Settle whether the user still needs to give their number, by the server's
 * profile rather than the phone alone:
 *
 * - The profile has a number the phone doesn't: restore it here, so the
 *   sheet asking for it (which can't be dismissed) never shows.
 * - The phone's number had reached the server but the profile no longer has
 *   one: forget it here, so the sheet asks again.
 * - A number typed offline that never reached the server is kept; the next
 *   sync sends it.
 *
 * Without an answer (offline, not configured, timed out) the phone's own
 * record decides. Overlapping calls share one check.
 */
export function checkRegistration(): Promise<void> {
  checkingRegistration ??= (async () => {
    try {
      if (!isSupabaseConfigured()) return;
      const before = getRegisteredPhone();
      const result = await Promise.race([
        callFunction<CallerIdInfo & { profilePhoneE164?: string | null }>("caller-id"),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), REGISTRATION_TIMEOUT_MS)),
      ]);
      // An older server that doesn't send the profile number can't tell us.
      if (!result?.ok || result.data.profilePhoneE164 === undefined) return;
      const { status, phoneE164, fallback, profilePhoneE164: server } = result.data;
      setCallerIdState({ status, phone: phoneE164, fallback });

      const local = getRegisteredPhone();
      // The number was saved or changed while we waited: the answer is stale.
      if (local !== before) return;
      if (server) {
        if (!local && shouldRestoreFromServer()) {
          registerPhone(server);
          setSyncedPhone(server);
        }
      } else if (local && getSyncedPhone() === local) {
        setSyncedPhone(null);
        forgetAccount();
      }
    } finally {
      markRegistrationChecked();
    }
  })().finally(() => {
    checkingRegistration = null;
  });
  return checkingRegistration;
}

/** At launch and on return to the app: push an unsent number, then refresh. */
export async function syncCallerIdInBackground(): Promise<void> {
  // First run, or no number yet (it may have reached the server from a
  // check that timed out): ask the server before the phone decides.
  if (!isRegistrationChecked() || !getRegisteredPhone()) await checkRegistration();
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
  track("caller_id_verification_started", { status: result.data.status });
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
  track("account_deleted");
  resetAnalytics();
  await signOut();
  clearTwilioToken();
  clearCallerIdState();
  forgetAccount();
  return { ok: true };
}

