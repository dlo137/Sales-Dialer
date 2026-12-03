import { Ionicons } from "@expo/vector-icons";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { colors } from "@/theme";

/**
 * The full-width pill under the pad. Accent with a glow to call; red to hang
 * up once a call is live.
 */
export function CallButton({
  height,
  live,
  disabled,
  busy,
  number,
  onPress,
}: {
  height: number;
  live: boolean;
  disabled: boolean;
  busy: boolean;
  /** The number as shown, for the screen reader. */
  number: string;
  onPress: () => void;
}) {
  const glow = !disabled && !live;
  const fg = live ? colors.text : colors.onAccent;

  return (
    <View style={[{ height }, disabled && { opacity: 0.35 }]}>
      {glow && Platform.OS === "android" ? (
        // Android shadows can't be coloured, so a soft accent layer stands in.
        <View pointerEvents="none" style={[s.androidGlow, { borderRadius: height }]} />
      ) : null}
      <Pressable
        onPress={onPress}
        disabled={disabled}
        style={({ pressed }) => [
          s.button,
          { borderRadius: height / 2, backgroundColor: live ? colors.danger : colors.bubbleAccent },
          glow && Platform.OS === "ios" ? s.iosGlow : null,
          pressed && { opacity: 0.85 },
        ]}
        accessibilityRole="button"
        accessibilityLabel={live ? "Hang up" : number ? `Call ${number}` : "Call"}
        accessibilityState={{ disabled, busy }}
      >
        <Ionicons
          name="call-outline"
          size={height * 0.42}
          color={fg}
          style={live ? { transform: [{ rotate: "135deg" }] } : undefined}
        />
        <Text style={[s.label, { color: fg, fontSize: Math.min(22, height * 0.4) }]} allowFontScaling={false}>
          {live ? "Hang up" : "Call"}
        </Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  button: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 16 },
  label: { fontWeight: "700" },
  iosGlow: {
    shadowColor: colors.bubbleAccent,
    shadowOpacity: 0.5,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 0 },
  },
  androidGlow: {
    position: "absolute",
    top: -6,
    bottom: -6,
    left: -6,
    right: -6,
    backgroundColor: colors.bubbleGlowAndroid,
  },
});
