import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { Alert, Pressable, SectionList, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Body, Button, Divider, EmptyState, TemperatureDot } from "@/components/ui";
import { formatDateTime, formatRelative } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { nextLineFor, startCall } from "@/services/calls";
import { upcomingFollowUps } from "@/services/lists";
import { colors, spacing, type } from "@/theme";

/** Everything you promised to call back, soonest first. */
export default function FollowUpsScreen() {
  const insets = useSafeAreaInsets();
  const { data, refresh } = useQuery(() => upcomingFollowUps(200));

  /**
   * Calling from here goes through the shared service, exactly as the dialer
   * does. It used to open `tel:` directly, so a call started from a follow-up
   * bypassed the provider entirely and was never recorded as an attempt.
   */
  async function callLead(leadId: number, phone: string | null) {
    if (!phone) return;

    // Same rule as the dialer and the lead screen.
    const line = nextLineFor(leadId);
    if (!line) {
      Alert.alert("No attempts left", "Both numbers have been tried for this lead.");
      return;
    }

    const result = await startCall({ leadId, line });
    refresh();
    if (!result.ok) {
      Alert.alert("Cannot call", result.message);
      return;
    }
    Alert.alert("Call started", "Record what happened from the dialer.");
  }

  const now = Math.floor(Date.now() / 1000);
  const due = data.filter((lead) => (lead.followUpAt ?? 0) <= now);
  const upcoming = data.filter((lead) => (lead.followUpAt ?? 0) > now);

  const sections = [
    { title: "Due now", data: due },
    { title: "Upcoming", data: upcoming },
  ].filter((section) => section.data.length > 0);

  return (
    <SectionList
      sections={sections}
      keyExtractor={(item) => String(item.id)}
      contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}
      stickySectionHeadersEnabled={false}
      ItemSeparatorComponent={() => <Divider />}
      ListEmptyComponent={
        <EmptyState
          icon="calendar-outline"
          title="No follow-ups scheduled"
          description="Mark a call as Follow Up while dialing, and it will show up here."
          action={<Button label="Go to lists" onPress={() => router.push("/")} />}
        />
      }
      renderSectionHeader={({ section }) => (
        <View style={s.sectionHeader}>
          <Body
            style={{
              fontSize: 12,
              fontWeight: "700",
              color: section.title === "Due now" ? colors.warning : colors.textFaint,
              letterSpacing: 0.5,
            }}
          >
            {section.title.toUpperCase()} · {section.data.length}
          </Body>
        </View>
      )}
      renderItem={({ item }) => (
        <Pressable
          onPress={() => router.push(`/lead/${item.id}`)}
          style={({ pressed }) => [s.row, pressed && { backgroundColor: colors.surfaceMuted }]}
        >
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <TemperatureDot temperature={item.temperature} />
              <Body style={{ fontWeight: "600", flexShrink: 1 }} numberOfLines={1}>
                {item.fullName || "Unnamed lead"}
              </Body>
            </View>
            <Body faint style={{ fontSize: 12, marginTop: 2 }} numberOfLines={1}>
              {item.listName}
              {item.company ? ` · ${item.company}` : ""}
            </Body>
            <Body
              style={{
                fontSize: 12,
                marginTop: 3,
                color: (item.followUpAt ?? 0) <= now ? colors.warning : colors.textMuted,
              }}
            >
              {formatRelative(item.followUpAt)} · {formatDateTime(item.followUpAt)}
            </Body>
            {item.followUpNote ? (
              <Body faint style={{ fontSize: 11, marginTop: 2 }} numberOfLines={1}>
                {item.followUpNote}
              </Body>
            ) : null}
          </View>

          <Pressable
            onPress={() => void callLead(item.id, item.phonePrimary)}
            disabled={!item.phonePrimary}
            hitSlop={10}
            style={[s.callButton, !item.phonePrimary && { opacity: 0.3 }]}
          >
            <Ionicons name="call" size={17} color={colors.onPrimary} />
          </Pressable>
        </Pressable>
      )}
    />
  );
}

const s = StyleSheet.create({
  sectionHeader: { paddingHorizontal: spacing.lg, paddingTop: spacing.lg, paddingBottom: spacing.sm },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  callButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
  },
});
