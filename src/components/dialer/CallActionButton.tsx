import { Ionicons } from "@expo/vector-icons";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";
import { colors } from "@/theme";

/**
 * What the big round button does right now. The screen decides; this only draws it.
 *
 *   call     solid cyan, ready to dial ("Call" / "Call alt")
 *   paused   the session is paused, so it can't dial
 *   calling  the call is being placed
 *   hangUp   a call is live; red stop, pressing hangs up (the attempt stays open)
 *   redial   the call is over but has no outcome yet
 */
export type CallAction = "call" | "paused" | "calling" | "hangUp" | "redial" | "next";

const SIZE = 84;

const LOOK: Record<CallAction, { icon: keyof typeof Ionicons.glyphMap | null; label: string }> = {
  call: { icon: "call", label: "Call" },
  paused: { icon: "pause", label: "Paused" },
  calling: { icon: null, label: "Calling…" },
  hangUp: { icon: "stop", label: "End" },
  redial: { icon: "refresh", label: "Redial" },
  next: { icon: "play-skip-forward", label: "Next" },
};

export function CallActionButton({
  action,
  label,
  disabled,
  onPress,
  accessibilityLabel,
}: {
  action: CallAction;
  /** Overrides the default label, e.g. "Call alt". */
  label?: string;
  disabled?: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  const look = LOOK[action];
  const solid = action === "call";
  const off = disabled || action === "calling" || action === "paused";
  /** Hanging up is the one red action; everything else is cyan. */
  const danger = action === "hangUp";
  const ring = danger ? colors.danger : colors.bubbleAccent;
  const fg = solid ? colors.onAccent : ring;
  const glow = !off;
  const r = SIZE / 2;

  return (
    <View style={[{ width: SIZE, height: SIZE }, off && action !== "calling" && { opacity: 0.4 }]}>
      {glow && Platform.OS === "android" ? (
        <View pointerEvents="none" style={[s.androidGlow, danger && { backgroundColor: colors.dangerSoft }]} />
      ) : null}
      <Pressable
        onPress={onPress}
        disabled={off}
        style={({ pressed }) => [
          s.disc,
          glow && Platform.OS === "ios" && [s.iosGlow, { shadowColor: ring }],
          pressed && { opacity: 0.85 },
        ]}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label ?? look.label}
        accessibilityState={{ disabled: off, busy: action === "calling" }}
      >
        <Svg width={SIZE} height={SIZE} style={StyleSheet.absoluteFill}>
          <Defs>
            <RadialGradient id="call-action-fill" cx="50%" cy="45%" r="55%">
              <Stop offset="0" stopColor={colors.emptyBadgeCenter} />
              <Stop offset="1" stopColor={colors.emptyBadgeEdge} />
            </RadialGradient>
          </Defs>
          <Circle
            cx={r}
            cy={r}
            r={r - 1}
            fill={solid ? colors.bubbleAccent : "url(#call-action-fill)"}
            stroke={ring}
            strokeWidth={2}
          />
          {solid ? null : (
            <Circle cx={r} cy={r} r={r - 6} fill="none" stroke={danger ? colors.dangerSoft : colors.bubbleAccentFaint} strokeWidth={1} />
          )}
        </Svg>

        {look.icon ? (
          <Ionicons name={look.icon} size={26} color={fg} />
        ) : (
          <ActivityIndicator color={colors.bubbleAccent} />
        )}
        <Text style={[s.label, { color: fg }]} numberOfLines={1} adjustsFontSizeToFit>
          {label ?? look.label}
        </Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  disc: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.emptyBadgeEdge,
    paddingHorizontal: 8,
  },
  iosGlow: {
    shadowColor: colors.bubbleAccent,
    shadowOpacity: 0.6,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 0 },
  },
  androidGlow: {
    position: "absolute",
    top: -6,
    left: -6,
    width: SIZE + 12,
    height: SIZE + 12,
    borderRadius: (SIZE + 12) / 2,
    backgroundColor: colors.bubbleGlowAndroid,
  },
  label: { fontSize: 17, fontWeight: "700", marginTop: 2 },
});
