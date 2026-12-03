import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { colors } from "@/theme";
import type { DialKeyDef } from "./keys";

const SPRING = { damping: 18, stiffness: 320 };

/** Gradient ids can't hold "*" or "#". */
const ID_SAFE: Record<string, string> = { "*": "star", "#": "pound" };

/**
 * One rounded-rectangle key: a diagonal dark fill, a cyan ring with a faint
 * second ring inside it, and the digit over its letters.
 */
export function DialKey({
  def,
  width,
  height,
  disabled,
  onPressIn,
  onPress,
  onLongPress,
}: {
  def: DialKeyDef;
  width: number;
  height: number;
  disabled?: boolean;
  onPressIn?: () => void;
  onPress: () => void;
  onLongPress?: () => void;
}) {
  const reduceMotion = useReducedMotion();
  /** 0 at rest, 1 while held. Drives the scale, the ring and the highlight together. */
  const held = useSharedValue(0);

  const radius = height * 0.22;
  const gradientId = `dialkey-${ID_SAFE[def.digit] ?? def.digit}`;
  const symbol = def.digit === "*" || def.digit === "#";

  const scale = useAnimatedStyle(() => ({ transform: [{ scale: 1 - 0.05 * held.get() }] }));
  const ring = useAnimatedStyle(() => ({ opacity: 0.7 + 0.3 * held.get() }));
  const highlight = useAnimatedStyle(() => ({ opacity: held.get() }));

  function setHeld(to: 0 | 1) {
    // Reduced motion still shows the press, just without the bounce.
    held.set(reduceMotion ? to : withSpring(to, SPRING));
  }

  return (
    <Animated.View style={[{ width, height }, !reduceMotion && scale, disabled && { opacity: 0.4 }]}>
      <Pressable
        onPressIn={() => {
          setHeld(1);
          onPressIn?.();
        }}
        onPressOut={() => setHeld(0)}
        onPress={onPress}
        onLongPress={onLongPress}
        disabled={disabled}
        style={s.fill}
        accessibilityRole="button"
        accessibilityLabel={def.spoken}
        accessibilityHint={onLongPress && def.digit === "0" ? "Long press for plus" : undefined}
        accessibilityState={{ disabled }}
      >
        <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
          <Defs>
            <LinearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor={colors.keyFillTop} />
              <Stop offset="1" stopColor={colors.keyFillBottom} />
            </LinearGradient>
          </Defs>
          <Rect width={width} height={height} rx={radius} fill={`url(#${gradientId})`} />
        </Svg>

        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { borderRadius: radius, backgroundColor: colors.keyPressHighlight }, highlight]}
        />
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, s.ring, { borderRadius: radius }, ring]}
        />
        <View pointerEvents="none" style={[s.innerRing, { borderRadius: Math.max(0, radius - 3) }]} />

        <Text
          style={[s.digit, { fontSize: height * (symbol ? 0.42 : 0.36), lineHeight: height * (symbol ? 0.48 : 0.42) }]}
          allowFontScaling={false}
        >
          {def.digit}
        </Text>
        {def.letters ? (
          <Text style={[s.letters, { fontSize: Math.min(12, Math.max(10, height * 0.16)) }]} allowFontScaling={false}>
            {def.letters}
          </Text>
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  // A key without letters has only the digit, so centring the column centres it.
  fill: { flex: 1, alignItems: "center", justifyContent: "center" },
  ring: { borderWidth: 1.5, borderColor: colors.bubbleAccent },
  innerRing: {
    position: "absolute",
    top: 3,
    left: 3,
    right: 3,
    bottom: 3,
    borderWidth: 1,
    borderColor: colors.bubbleAccentFaint,
  },
  digit: { color: colors.text, fontWeight: "800", fontVariant: ["tabular-nums"] },
  letters: { color: colors.keyLetters, fontWeight: "600", letterSpacing: 3, marginTop: 1, marginLeft: 3 },
});
