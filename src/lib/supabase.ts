import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * The Supabase client, used for exactly one thing: calling Edge Functions.
 *
 * No app data goes to Supabase. Leads, call attempts and settings stay in the
 * on-device SQLite database, as they always have. Supabase is here because
 * Twilio's API key secret cannot ship inside the app, so a server has to mint
 * the short-lived access token instead — see `@/services/twilio`.
 *
 * Because there is no sign-in yet there is no session to keep, which is why
 * auth persistence is switched off: it also means no AsyncStorage dependency.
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
 * all — throwing during module evaluation would take the whole app down.
 */
export function getSupabase(): SupabaseClient {
  if (!isSupabaseConfigured()) throw new SupabaseNotConfiguredError();

  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        // Nothing signs in, so there is no session to store or refresh.
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }

  return client;
}
