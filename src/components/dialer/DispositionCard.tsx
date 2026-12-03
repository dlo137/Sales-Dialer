import { useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { GlowCard } from "@/components/ui";
import { OUTCOME_LIST, type Outcome, type OutcomeDefinition } from "@/lib/dialing/outcomes";
import { colors, spacing } from "@/theme";

const COLUMNS = 3;

/** Grouped by colour: cyan (positive), then white (neutral), then red (negative). */
const TONE_ORDER: Record<OutcomeDefinition["tone"], number> = { positive: 0, neutral: 1, negative: 2 };
// sort() is stable, so each group keeps OUTCOME_LIST's own order.
// Bad number is left off the card; it stays a valid outcome everywhere else.
const HIDDEN = new Set<Outcome>(["bad_number"]);
const ORDERED = OUTCOME_LIST.filter((def) => !HIDDEN.has(def.value)).sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone]);

/** In rows of three; a short last row keeps the same cell width. */
const ROWS: OutcomeDefinition[][] = [];
for (let i = 0; i < ORDERED.length; i += COLUMNS) ROWS.push(ORDERED.slice(i, i + COLUMNS));

/**
 * "What happened?": every outcome as a pill, then Skip. Only shown while a
 * call is open, so the old "place the call first" hint is no longer needed.
 */
export function DispositionCard({
  onOutcome,
  onSkip,
}: {
  onOutcome: (outcome: Outcome) => void;
  onSkip: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const shown = useSharedValue(reduceMotion ? 1 : 0);

  useEffect(() => {
    shown.set(reduceMotion ? 1 : withTiming(1, { duration: 280 }));
  }, [reduceMotion, shown]);

  const entrance = useAnimatedStyle(() => ({
    opacity: shown.get(),
    transform: [{ translateY: (1 - shown.get()) * 12 }],
  }));

  return (
    <Animated.View style={entrance}>
      <GlowCard radius={22} style={s.card} contentStyle={s.content}>
        <Text style={s.title} accessibilityRole="header">
          What happened?
        </Text>

        <View style={s.grid}>
          {ROWS.map((row) => (
            <View key={row[0].value} style={s.row}>
              {row.map((def) => (
                <OutcomePill key={def.value} def={def} onPress={() => onOutcome(def.value)} />
              ))}
              {Array.from({ length: COLUMNS - row.length }, (_, i) => (
                <View key={`gap-${i}`} style={s.cell} />
              ))}
            </View>
          ))}
        </View>

        <Pressable
          onPress={onSkip}
          style={({ pressed }) => [s.pill, s.neutral, s.skip, pressed && s.pressed]}
          accessibilityRole="button"
        >
          <Text style={s.neutralText}>Skip</Text>
        </Pressable>
      </GlowCard>
    </Animated.View>
  );
}

function OutcomePill({ def, onPress }: { def: OutcomeDefinition; onPress: () => void }) {
  const tone = def.tone === "positive" ? s.positive : def.tone === "negative" ? s.negative : s.neutral;
  const text = def.tone === "positive" ? s.positiveText : def.tone === "negative" ? s.negativeText : s.neutralText;

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [s.pill, s.cell, tone, pressed && s.pressed]}
      accessibilityRole="button"
    >
      <Text style={text} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
        {def.label}
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  card: { marginHorizontal: spacing.lg, marginTop: spacing.md },
  content: { padding: 14 },
  title: { color: colors.text, fontSize: 16, fontWeight: "700" },
  grid: { gap: 8, marginTop: spacing.sm },
  row: { flexDirection: "row", gap: 8 },
  pill: {
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  /** One of three equal columns. */
  cell: { flex: 1 },
  positive: { borderWidth: 1, borderColor: colors.bubbleAccent },
  neutral: { borderWidth: 1, borderColor: colors.hudLightBorder },
  negative: { borderWidth: 1, borderColor: colors.danger },
  positiveText: { color: colors.bubbleAccent, fontSize: 13, fontWeight: "600" },
  neutralText: { color: colors.text, fontSize: 13, fontWeight: "600" },
  negativeText: { color: colors.danger, fontSize: 13, fontWeight: "600" },
  skip: { marginTop: spacing.sm, borderRadius: 18 },
  pressed: { opacity: 0.7 },
});
