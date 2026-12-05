import { router } from "expo-router";
import { ensureCallerIdOrPrompt, promptCallerIdVerification } from "@/lib/callerId/prompt";
import { useCallback } from "react";
import { Alert, SectionList, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FadeIn, useFocusCount } from "@/components/FadeIn";
import { FollowUpCard } from "@/components/follow-ups/FollowUpCard";
import { Button, EmptyState } from "@/components/ui";
import { checkCallAllowed } from "@/lib/entitlements/freeTier";
import { showPaywall } from "@/lib/entitlements/useFreeTier";
import { useQuery } from "@/lib/use-query";
import { nextLineFor, startCall } from "@/services/calls";
import { upcomingFollowUps } from "@/services/lists";
import { getSettings } from "@/services/settings";
import { colors, spacing } from "@/theme";

/** Everything you promised to call back, soonest first. */
export default function FollowUpsScreen() {
  const insets = useSafeAreaInsets();
  // Replays the fade-in every time the tab is opened.
  const focusCount = useFocusCount();
  const { data, refresh } = useQuery(() => upcomingFollowUps(200));
  const { data: settings } = useQuery(() => getSettings());

  /**
   * Calling from here goes through the shared service, exactly as the dialer
   * does. It used to open `tel:` directly, so a call started from a follow-up
   * bypassed the provider entirely and was never recorded as an attempt.
   */
  const callLead = useCallback(
    async (leadId: number, phone: string | null) => {
      if (!phone) return;
      if (!checkCallAllowed().allowed) {
        showPaywall("call_limit");
        return;
      }
      if (!ensureCallerIdOrPrompt()) return;

      // Same rule as the dialer and the lead screen.
      const line = nextLineFor(leadId);
      if (!line) {
        Alert.alert("No attempts left", "Both numbers have been tried for this lead.");
        return;
      }

      const result = await startCall({ leadId, line });
      refresh();
      if (!result.ok) {
        if (result.code === "call_limit") showPaywall("call_limit");
        else if (result.code === "list_locked") showPaywall("list_limit");
        else if (result.code === "caller_id_unverified") promptCallerIdVerification();
        else Alert.alert("Cannot call", result.message);
        return;
      }
      Alert.alert("Call started", "Record what happened from the dialer.");
    },
    [refresh],
  );

  const onCall = useCallback((leadId: number, phone: string | null) => void callLead(leadId, phone), [callLead]);
  const onOpen = useCallback((leadId: number) => router.push(`/lead/${leadId}`), []);

  const now = Math.floor(Date.now() / 1000);
  const due = data.filter((lead) => (lead.followUpAt ?? 0) <= now);
  const upcoming = data.filter((lead) => (lead.followUpAt ?? 0) > now);

  const sections = [
    { title: "Due now", data: due },
    { title: "Upcoming", data: upcoming },
  ].filter((section) => section.data.length > 0);

  /** Where each section starts in the fade-in order: its heading, then its cards. */
  const firstOrder = (title: string) => (title === "Due now" || sections.length === 1 ? 0 : due.length + 1);

  return (
    <SectionList
      sections={sections}
      keyExtractor={(item) => String(item.id)}
      // With nothing to list, let the empty state fill the screen.
      contentContainerStyle={{ flexGrow: sections.length === 0 ? 1 : 0, paddingBottom: insets.bottom + spacing.xxl }}
      stickySectionHeadersEnabled={false}
      ListEmptyComponent={
        <FadeIn replayKey={focusCount} style={{ flex: 1 }}>
          <EmptyState
            size="lg"
            icon="calendar-outline"
            title="No follow-ups scheduled"
            description="Mark a call as Follow Up while dialing, and it will show up here."
            action={
              <Button label="Go to lists" variant="accent" size="pill" glow fullWidth onPress={() => router.push("/")} />
            }
          />
        </FadeIn>
      }
      renderSectionHeader={({ section }) => (
        <FadeIn order={firstOrder(section.title)} replayKey={focusCount}>
          <View style={s.sectionHeader} accessibilityRole="header">
            <Text style={s.sectionLabel}>
              {section.title.toUpperCase()} ·{" "}
              <Text style={{ color: section.title === "Due now" ? colors.warning : colors.bubbleAccent }}>
                {section.data.length}
              </Text>
            </Text>
          </View>
        </FadeIn>
      )}
      renderItem={({ item, index, section }) => (
        <FadeIn order={firstOrder(section.title) + 1 + index} replayKey={focusCount}>
          <FollowUpCard
            item={item}
            isDue={(item.followUpAt ?? 0) <= now}
            haptics={settings.hapticsEnabled}
            onOpen={onOpen}
            onCall={onCall}
          />
        </FadeIn>
      )}
    />
  );
}

const s = StyleSheet.create({
  sectionHeader: { paddingHorizontal: spacing.lg, paddingTop: spacing.lg, paddingBottom: spacing.md },
  sectionLabel: { color: colors.sectionLabel, fontSize: 13, fontWeight: "800", letterSpacing: 2.5 },
});
