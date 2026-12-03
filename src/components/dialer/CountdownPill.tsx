import { Ionicons } from "@expo/vector-icons";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { colors, spacing, type } from "@/theme";

/**
 * The automatic modes' countdown to the next call, with Now and Hold beside it.
 * Replaces the old countdown card; the buttons do exactly what they did there.
 */
export function CountdownPill({
  seconds,
  secondary,
  autoOutcome,
  onNow,
  onHold,
}: {
  seconds: number;
  /** The next call goes to the alternate number. */
  secondary: boolean;
  /** An outcome the dialer recorded by itself, shown so it isn't a surprise. */
  autoOutcome: string | null;
  onNow: () => void;
  onHold: () => void;
}) {
  return (
    <View style={s.wrap}>
      <View style={s.row}>
        <View>
          {Platform.OS === "android" ? <View pointerEvents="none" style={s.androidGlow} /> : null}
          <View style={[s.pill, Platform.OS === "ios" && s.iosGlow]} accessibilityLiveRegion="polite">
            <Ionicons name="call-outline" size={18} color={colors.bubbleAccent} />
            <Text style={s.text}>
              {secondary ? "Alt number in " : "Next call in "}
              <Text style={type.tabular}>{seconds}s</Text>
            </Text>
          </View>
        </View>

        <Pressable onPress={onNow} hitSlop={10} accessibilityRole="button" accessibilityLabel="Call now">
          <Text style={s.action}>Now</Text>
        </Pressable>
        <Pressable onPress={onHold} hitSlop={10} accessibilityRole="button" accessibilityLabel="Hold the countdown">
          <Text style={[s.action, { color: colors.hudMuted }]}>Hold</Text>
        </Pressable>
      </View>

      {autoOutcome ? (
        <Text style={s.auto}>Recorded {autoOutcome.replace("_", " ")} automatically</Text>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { alignItems: "center", marginTop: spacing.lg },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.lg },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    height: 44,
    paddingHorizontal: 20,
    borderRadius: 22,
    borderWidth: 1.5,
    borderColor: colors.bubbleAccent,
    backgroundColor: colors.hudBackground,
  },
  iosGlow: {
    shadowColor: colors.bubbleAccent,
    shadowOpacity: 0.55,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 0 },
  },
  androidGlow: {
    position: "absolute",
    top: -4,
    bottom: -4,
    left: -4,
    right: -4,
    borderRadius: 26,
    backgroundColor: colors.bubbleGlowAndroid,
  },
  text: { color: colors.text, fontSize: 17, fontWeight: "700" },
  action: { color: colors.bubbleAccent, fontSize: 15, fontWeight: "700" },
  auto: { color: colors.textFaint, fontSize: 12, marginTop: spacing.sm },
});
