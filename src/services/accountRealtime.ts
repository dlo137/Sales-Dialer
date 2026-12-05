import type { RealtimeChannel } from "@supabase/supabase-js";
import { getSupabase, isSupabaseConfigured } from "@/lib/supabase";
import { refreshCallerId } from "@/services/callerId";
import { syncPlanWithServer } from "@/services/plan";

/**
 * Live updates to the user's account from the server.
 *
 * The caller ID is verified on the server: Twilio's webhook marks it verified
 * or failed while the app may be on any screen. Supabase Realtime tells the
 * app the moment the user's caller-ID row or profile changes, and the app then
 * asks the caller-id function again, which updates the cache every screen
 * reads (Settings included). A profile change can also be the plan, which
 * plan-sync saves after checking RevenueCat: the app then syncs the plan
 * again, so the plan the phone shows follows the server's.
 *
 * The event itself is only a nudge, so a missed one costs nothing: launch,
 * foreground and Settings all refresh too.
 *
 * It never signs in by itself. It follows the session: subscribing when one
 * starts (or is restored at launch) and moving to the new user after the
 * account is deleted and the app signs in again.
 */

const REFRESH_DELAY_MS = 300;

let channel: RealtimeChannel | null = null;
let watchedUserId: string | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let planTimer: ReturnType<typeof setTimeout> | null = null;

/** One refresh for a burst of events: a verification writes a few in a row. */
function scheduleRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshCallerId();
  }, REFRESH_DELAY_MS);
}

/**
 * The plan, after the profile changed. plan-sync writes only when the plan
 * differs, so the event its own write sends back costs one check, not a loop.
 */
function schedulePlanSync(): void {
  if (planTimer) clearTimeout(planTimer);
  planTimer = setTimeout(() => {
    planTimer = null;
    void syncPlanWithServer();
  }, REFRESH_DELAY_MS);
}

function clearTimers(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  if (planTimer) clearTimeout(planTimer);
  refreshTimer = null;
  planTimer = null;
}

function unsubscribe(): void {
  if (channel) void getSupabase().removeChannel(channel);
  channel = null;
  watchedUserId = null;
}

function subscribe(userId: string): void {
  if (watchedUserId === userId && channel) return;
  unsubscribe();
  watchedUserId = userId;
  channel = getSupabase()
    .channel(`account:${userId}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "user_caller_ids", filter: `user_id=eq.${userId}` },
      scheduleRefresh,
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "profiles", filter: `id=eq.${userId}` },
      () => {
        scheduleRefresh();
        schedulePlanSync();
      },
    )
    .subscribe((status) => {
      // Joined (or rejoined after a dropped connection): anything that changed
      // while it wasn't listening is picked up now.
      if (status === "SUBSCRIBED") {
        scheduleRefresh();
        schedulePlanSync();
      }
    });
}

/** Start following the signed-in user's account. Returns a stop function. */
export function watchAccountChanges(): () => void {
  if (!isSupabaseConfigured()) return () => {};
  const supabase = getSupabase();
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    const userId = session?.user.id ?? null;
    if (!userId) return unsubscribe();
    // Realtime reads the token when it joins; a refreshed token is handed
    // over by supabase-js, so only a different user means a new channel.
    if (event === "INITIAL_SESSION" || event === "SIGNED_IN" || event === "TOKEN_REFRESHED") {
      // Outside the callback: supabase-js warns against awaiting in it.
      setTimeout(() => subscribe(userId), 0);
    }
  });
  return () => {
    data.subscription.unsubscribe();
    clearTimers();
    unsubscribe();
  };
}
