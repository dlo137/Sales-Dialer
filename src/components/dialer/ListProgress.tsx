import { StyleSheet, Text, View } from "react-native";
import { colors, spacing, type } from "@/theme";

/** "Morning call list ............ 13 of 60", over a thin cyan bar. */
export function ListProgress({ name, done, total }: { name: string; done: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.max(0, (done / total) * 100)) : 0;

  return (
    <View
      style={s.wrap}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`${name}: ${done} of ${total} done`}
      accessibilityValue={{ min: 0, max: total, now: done }}
    >
      <View style={s.row}>
        <Text style={s.name} numberOfLines={1}>
          {name}
        </Text>
        <Text style={s.count}>
          {done.toLocaleString()} of {total.toLocaleString()}
        </Text>
      </View>
      <View style={s.track}>
        <View style={[s.fill, { width: `${pct}%` }]} />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: spacing.lg, marginTop: spacing.lg },
  row: { flexDirection: "row", alignItems: "baseline", gap: spacing.md },
  name: { flex: 1, color: colors.hudMuted, fontSize: 15 },
  count: { color: colors.hudMuted, fontSize: 15, ...type.tabular },
  track: { height: 4, borderRadius: 2, backgroundColor: colors.hudTrack, marginTop: spacing.sm, overflow: "hidden" },
  fill: { height: 4, borderRadius: 2, backgroundColor: colors.bubbleAccent },
});
