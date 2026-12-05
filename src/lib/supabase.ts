import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { posthog } from "@/config/posthog";

/**
 * The Supabase client, used to call Edge Functions as the signed-in user.
 *
 * Leads, call attempts and settings stay in the on-device SQLite database.
 * Supabase holds only the account: an anonymous user per install, its profile
 * phone number and its verified caller ID. The user never sees a sign-in; the
 * session is created on first launch and kept in SQLite (expo-sqlite's
 * key-value store), so it survives restarts but not a reinstall.
 */

/**
 * These must be written as full static references. Expo's Babel transform
 * inlines `process.env.EXPO_PUBLIC_*` by matching the literal expression, so
 * destructuring or computing the name would leave them undefined at runtime.
 */
const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? "";
const SUPABASE_PUBLISHABLE_KEY = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";

export class SupabaseNotConfiguredError extends Error {
  constructor() {
    super(
      "Supabase is not configured.\nSet EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY, then restart the bundler.",
    );
    this.name = "SupabaseNotConfiguredError";
  }
}

export function isSupabaseConfigured(): boolean {
  return SUPABASE_URL.trim().length > 0 && SUPABASE_PUBLISHABLE_KEY.trim().length > 0;
}

let client: SupabaseClient | null = null;

/**
 * Built on first use rather than at import time.
 *
 * `@/services/calls` reaches this module through the calling providers, and
 * that path has to stay importable in Expo Go with no Supabase configured at
 * all, and in Node tests, which can't load expo-sqlite: throwing or loading
 * native code during module evaluation would take the whole app down.
 */
export function getSupabase(): SupabaseClient {
  if (!isSupabaseConfigured()) throw new SupabaseNotConfiguredError();

  if (!client) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const storage = (require("expo-sqlite/kv-store") as typeof import("expo-sqlite/kv-store")).default;
    client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        storage,
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    });
  }

  return client;
}

let signingIn: Promise<string> | null = null;
let identifiedUserId: string | null = null;

/** Identify a new or restored Supabase session once, using its stable auth UUID. */
function identifySession(userId: string): void {
  if (identifiedUserId === userId) return;
  posthog?.identify(userId);
  identifiedUserId = userId;
}

/**
 * The signed-in user's id, signing in anonymously the first time.
 *
 * Every Edge Function call after this carries the user's token, which is how
 * the server knows whose caller ID a call should show. Concurrent callers
 * share one sign-in rather than creating two users. The same stable UUID also
 * identifies PostHog once, so subsequent events and captured errors inherit it.
 */
export async function ensureSession(): Promise<string> {
  const supabase = getSupabase();
  const { data } = await supabase.auth.getSession();
  if (data.session?.user.id) {
    identifySession(data.session.user.id);
    return data.session.user.id;
  }

  signingIn ??= (async () => {
    const { data: signedIn, error } = await supabase.auth.signInAnonymously();
    if (error || !signedIn.user) throw new Error(error?.message ?? "Could not sign in.");
    identifySession(signedIn.user.id);
    return signedIn.user.id;
  })().finally(() => {
    signingIn = null;
  });
  return signingIn;
}

/** Forget the session, after the account is deleted. The next call signs in afresh. */
export async function signOut(): Promise<void> {
  if (client) await client.auth.signOut({ scope: "local" }).catch(() => undefined);
  posthog?.reset();
  identifiedUserId = null;
}
