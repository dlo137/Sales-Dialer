import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from "react-native";
import { colors } from "@/theme";

export type PillTone = "neutral" | "accent" | "danger" | "gold";

const TONES: Record<PillTone, { fg: string; border: string }> = {
  neutral: { fg: colors.text, border: colors.hudLightBorder },
  accent: { fg: colors.bubbleAccent, border: colors.bubbleAccent },
  danger: { fg: colors.danger, border: colors.danger },
  gold: { fg: colors.gold, border: colors.gold },
};

/** A rounded outline button, tinted by what it does. 36pt tall unless `style` says otherwise. */
export function Pill({
  label,
  icon,
  tone = "neutral",
  onPress,
  disabled,
  style,
  accessibilityLabel,
}: {
  label: string;
  icon?: keyof typeof Ionicons.glyphMap;
  tone?: PillTone;
  onPress: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const { fg, border } = TONES[tone];
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        s.pill,
        { borderColor: border },
        pressed && { opacity: 0.7 },
        disabled && { opacity: 0.4 },
        style,
      ]}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
    >
      {icon ? <Ionicons name={icon} size={15} color={fg} /> : null}
      <Text style={[s.text, { color: fg }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 36,
    paddingHorizontal: 16,
    borderRadius: 18,
    borderWidth: 1,
  },
  text: { fontSize: 14, fontWeight: "600" },
});
