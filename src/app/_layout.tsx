import { Stack, usePathname } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useMigrations } from "drizzle-orm/expo-sqlite/migrator";
import { useEffect, useRef, useState } from "react";
import { PostHogProvider } from "posthog-react-native";
import { ActivityIndicator, AppState, StyleSheet, Text, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import migrations from "../../drizzle/migrations";
import { FloatingCall } from "@/components/FloatingCall";
import { getDb } from "@/db";
import { refreshEntitlement } from "@/lib/entitlements/freeTier";
import { configureRevenueCat } from "@/lib/entitlements/revenuecat";
import { posthogLogger } from "@/lib/posthogLogger";
import { watchAccountChanges } from "@/services/accountRealtime";
import { syncCallerIdInBackground } from "@/services/callerId";
import { initSettings } from "@/services/settings";
import { posthog } from "@/config/posthog";
import { colors, spacing } from "@/theme";

/**
 * Nothing renders until the on-device database exists.
 *
 * `useMigrations` runs the SQL bundled at build time, so a fresh install builds
 * its own schema on first launch — there is no setup step and no server.
 */
export default function RootLayout() {
  const { success, error } = useMigrations(getDb(), migrations);
  const [ready, setReady] = useState(false);
  const pathname = usePathname();
  const previousPathname = useRef<string | undefined>(undefined);

  // Expo Router requires manual screen tracking. Do not include route params,
  // which can contain lead and other user-entered data.
  useEffect(() => {
    if (previousPathname.current !== pathname) {
      posthog?.screen(pathname, {
        previous_screen: previousPathname.current ?? null,
      });
      previousPathname.current = pathname;
    }
  }, [pathname]);

  useEffect(() => {
    if (!error) return;
    posthogLogger.error("database migration failed", { stage: "migration" });
  }, [error]);

  useEffect(() => {
    if (!success) return;
    // Load stored settings once the tables exist, so phone parsing uses the
    // configured region from the very first screen.
    initSettings();
    posthogLogger.info("database initialized", { initialization_source: "bundled_migrations" });
    setReady(true);
  }, [success]);

  // Ask the store about the plan at launch and whenever the app comes back.
  // Never blocks: until it answers, the last known plan stands.
  useEffect(() => {
    if (!ready) return;
    // RevenueCat writes its answers to the database, so it starts once the
    // tables exist. Without a key for this build the stub stays in place.
    configureRevenueCat();
    void refreshEntitlement();
    // The caller ID's state, and the profile number if it hasn't reached the
    // server yet (first launch offline, or a number changed offline).
    void syncCallerIdInBackground();
    // While the app is open, the server's word on the caller ID (Twilio's
    // verification webhook) arrives live rather than at the next launch.
    const stopWatching = watchAccountChanges();
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      posthogLogger.info("app returned to foreground", { refresh_scope: "account_and_caller_id" });
      void refreshEntitlement();
      void syncCallerIdInBackground();
    });
    return () => {
      sub.remove();
      stopWatching();
    };
  }, [ready]);

  if (error) {
    return (
      <View style={s.center}>
        <Text style={s.errorTitle}>Could not open the database</Text>
        <Text style={s.errorBody}>{error.message}</Text>
        <Text style={s.errorHint}>
          Reinstalling the app from Expo Go will rebuild it from scratch.
        </Text>
      </View>
    );
  }

  if (!ready) {
    return (
      <View style={s.center}>
        <ActivityIndicator color={colors.primary} />
        <Text style={s.loading}>Preparing your dialer…</Text>
      </View>
    );
  }

  return posthog ? (
    <PostHogProvider client={posthog}>
      <AppNavigator />
    </PostHogProvider>
  ) : (
    <AppNavigator />
  );
}

/** The app's screens, once the database is open. */
function AppNavigator() {
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.background }}>
      <StatusBar style="light" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.surface },
          headerTintColor: colors.text,
          headerTitleStyle: { fontWeight: "700", fontSize: 17 },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="list/[id]" options={{ title: "List" }} />
        <Stack.Screen name="lead/[id]" options={{ title: "Lead" }} />
        <Stack.Screen
          name="dial/[sessionId]"
          // The header stays hidden; the title is what the next screen's back button says.
          options={{ title: "Session", headerShown: false, animation: "slide_from_bottom", gestureEnabled: false }}
        />
        <Stack.Screen name="paywall" options={{ title: "Upgrade", presentation: "modal" }} />
        <Stack.Screen name="phone-number" options={{ headerShown: false, presentation: "modal" }} />
        <Stack.Screen name="caller-id" options={{ headerShown: false, gestureEnabled: true }} />
      </Stack>

      {/* Outside the navigator on purpose: a call belongs to the app, not to
        * whichever screen happens to be on top, so it survives navigation. */}
      <FloatingCall />
    </GestureHandlerRootView>
  );
}

const s = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.background,
    padding: spacing.xl,
  },
  loading: { color: colors.textMuted, marginTop: spacing.md, fontSize: 14 },
  errorTitle: { color: colors.danger, fontSize: 16, fontWeight: "700", textAlign: "center" },
  errorBody: { color: colors.textMuted, fontSize: 13, marginTop: spacing.sm, textAlign: "center" },
  errorHint: { color: colors.textFaint, fontSize: 12, marginTop: spacing.md, textAlign: "center" },
});
