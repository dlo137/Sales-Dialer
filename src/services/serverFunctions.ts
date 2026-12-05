import { FunctionsHttpError } from "@supabase/supabase-js";
import { ensureSession, getSupabase, isSupabaseConfigured } from "@/lib/supabase";

/** Calling the Edge Functions as the signed-in user, with errors the app can show. */

export type FunctionFailure = { ok: false; code: string; message: string };
export type FunctionResult<T> = { ok: true; data: T } | FunctionFailure;

const OFFLINE: FunctionFailure = {
  ok: false,
  code: "network",
  message: "Couldn't reach the server. Check your connection and try again.",
};

export async function callFunction<T>(
  name: string,
  body: Record<string, unknown> = {},
): Promise<FunctionResult<T>> {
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
