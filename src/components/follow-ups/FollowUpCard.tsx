import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { memo } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from "react-native-reanimated";
import { GlowCard, TemperatureDot } from "@/components/ui";
import { formatDateTime, formatRelative } from "@/lib/format";
import type { upcomingFollowUps } from "@/services/lists";
import { colors, spacing } from "@/theme";

export type FollowUpItem = ReturnType<typeof upcomingFollowUps>[number];

const SPRING = { damping: 16, stiffness: 320 };
const DOT = 8;
const DOT_GAP = spacing.sm;
/** Wide enough for the "Due now" pill; the text column never runs under it. */
const RIGHT_COLUMN = 96;
const CALL = 44;

/**
 * One follow-up as a glowing card: who, from which list, when, and a call
 * button. Memoised, so a list of 200 only re-renders the cards that changed.
 */
export const FollowUpCard = memo(function FollowUpCard({
  item,
  isDue,
  haptics,
  onOpen,
  onCall,
}: {
  item: FollowUpItem;
  isDue: boolean;
  haptics: boolean;
  onOpen: (leadId: number) => void;
  onCall: (leadId: number, phone: string | null) => void;
}) {
  const name = item.fullName || "Unnamed lead";
  // Lines 2-4 start where the name does, not under the temperature dot.
  const indent = item.temperature === "unclassified" ? 0 : DOT + DOT_GAP;
  const timeColor = isDue ? colors.warning : colors.textMuted;
  const when = `${formatRelative(item.followUpAt)} · ${formatDateTime(item.followUpAt)}`;

  return (
    <GlowCard
      onPress={() => onOpen(item.id)}
      style={s.card}
      contentStyle={s.content}
      accessibilityLabel={`${name}, ${item.listName}. ${isDue ? "Due now" : "Upcoming"}, ${when}.`}
      accessibilityHint="Opens the lead"
    >
      <View style={s.text}>
        <View style={s.nameRow}>
          <TemperatureDot temperature={item.temperature} size={DOT} />
          <Text style={s.name} numberOfLines={1}>
            {name}
          </Text>
        </View>

        <Text style={[s.list, { marginLeft: indent }]} numberOfLines={1}>
          {item.listName}
          {item.company ? ` · ${item.company}` : ""}
        </Text>

        <View style={[s.timeRow, { marginLeft: indent }]}>
          <Ionicons name="time-outline" size={15} color={timeColor} />
          <Text style={[s.time, { color: timeColor }]} numberOfLines={1}>
            {when}
          </Text>
        </View>

        {item.followUpNote ? (
          <Text style={[s.note, { marginLeft: indent }]} numberOfLines={1}>
            {item.followUpNote}
          </Text>
        ) : null}
      </View>

      <View style={s.right}>
        <View style={[s.pill, isDue ? s.pillDue : s.pillUpcoming]}>
          <Text style={[s.pillText, { color: isDue ? colors.warning : colors.bubbleAccent }]}>
            {isDue ? "Due now" : "Upcoming"}
          </Text>
        </View>
        <CallButton
          enabled={Boolean(item.phonePrimary)}
          haptics={haptics}
          name={name}
          onPress={() => onCall(item.id, item.phonePrimary)}
        />
      </View>
    </GlowCard>
  );
});

/** Its own target, so a tap here calls rather than opening the lead. */
function CallButton({
  enabled,
  haptics,
  name,
  onPress,
}: {
  enabled: boolean;
  haptics: boolean;
  name: string;
  onPress: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const held = useSharedValue(0);
  const scale = useAnimatedStyle(() => ({ transform: [{ scale: 1 - 0.08 * held.get() }] }));

  function setHeld(to: 0 | 1) {
    held.set(reduceMotion ? to : withSpring(to, SPRING));
  }

  return (
    <Animated.View style={[!reduceMotion && scale, !enabled && { opacity: 0.3 }]}>
      {enabled && Platform.OS === "android" ? (
        <View pointerEvents="none" style={s.callGlowAndroid} />
      ) : null}
      <Pressable
        onPress={onPress}
        onPressIn={() => {
          setHeld(1);
          if (haptics) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        }}
        onPressOut={() => setHeld(0)}
        disabled={!enabled}
        hitSlop={10}
        style={[s.call, enabled && Platform.OS === "ios" && s.callGlowIos]}
        accessibilityRole="button"
        accessibilityLabel={`Call ${name}`}
        accessibilityState={{ disabled: !enabled }}
      >
        <Ionicons name="call-outline" size={22} color={colors.onAccent} />
      </Pressable>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  card: { marginHorizontal: spacing.lg, marginBottom: spacing.md },
  content: { flexDirection: "row", gap: spacing.md },
  text: { flex: 1, minWidth: 0 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: DOT_GAP },
  name: {
    flexShrink: 1,
    color: colors.text,
    fontSize: 18,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  list: { color: colors.textMuted, fontSize: 14, marginTop: 4 },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: spacing.sm },
  time: { flexShrink: 1, fontSize: 15 },
  note: { color: colors.textFaint, fontSize: 12, marginTop: 4 },
  right: { width: RIGHT_COLUMN, alignItems: "flex-end", justifyContent: "space-between", gap: spacing.md },
  pill: {
    height: 22,
    paddingHorizontal: 14,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  pillUpcoming: { borderColor: colors.accentRing, backgroundColor: colors.keyGhostFill },
  pillDue: { borderColor: colors.warningRing, backgroundColor: colors.warningFaint },
  pillText: { fontSize: 13, fontWeight: "600" },
  call: {
    width: CALL,
    height: CALL,
    borderRadius: CALL / 2,
    backgroundColor: colors.bubbleAccent,
    alignItems: "center",
    justifyContent: "center",
  },
  callGlowIos: {
    shadowColor: colors.bubbleAccent,
    shadowOpacity: 0.6,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 0 },
  },
  callGlowAndroid: {
    position: "absolute",
    top: -4,
    left: -4,
    width: CALL + 8,
    height: CALL + 8,
    borderRadius: (CALL + 8) / 2,
    backgroundColor: colors.bubbleGlowAndroid,
  },
});
