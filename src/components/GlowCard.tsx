import type { ReactNode } from "react";
import { Platform, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { colors, spacing } from "@/theme";

const SPRING = { damping: 18, stiffness: 320 };

/**
 * A dark card with a diagonal navy fill, a cyan ring with a faint second ring
 * inside it, and a soft cyan glow: the surface the follow-ups list is built
 * from, meant for any screen that wants the same look.
 *
 * Pass `onPress` to make the whole card pressable; it then scales down a touch
 * and brightens while held. Anything pressable inside it (a call button, say)
 * stays its own target.
 */
export function GlowCard({
  children,
  onPress,
  radius = 20,
  glow = true,
  style,
  contentStyle,
  accessibilityLabel,
  accessibilityHint,
}: {
  children: ReactNode;
  onPress?: () => void;
  radius?: number;
  glow?: boolean;
  /** The card's own box: margins, width. */
  style?: StyleProp<ViewStyle>;
  /** The inside: padding (16 by default), layout of the children. */
  contentStyle?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}) {
  const reduceMotion = useReducedMotion();
  const held = useSharedValue(0);

  const scale = useAnimatedStyle(() => ({ transform: [{ scale: 1 - 0.02 * held.get() }] }));
  const highlight = useAnimatedStyle(() => ({ opacity: held.get() }));

  function setHeld(to: 0 | 1) {
    held.set(reduceMotion ? to : withSpring(to, SPRING));
  }

  const surface = (
    <>
      {/* Percent sizes let the gradient fill whatever height the content gives
          the card, with no measuring pass per row. */}
      <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
        <Defs>
          <LinearGradient id="glow-card-fill" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={colors.keyFillTop} />
            <Stop offset="1" stopColor={colors.emptyBadgeEdge} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" rx={radius} fill="url(#glow-card-fill)" />
      </Svg>
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { borderRadius: radius, backgroundColor: colors.keyPressHighlight }, highlight]}
      />
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, s.ring, { borderRadius: radius }]} />
      <View pointerEvents="none" style={[s.innerRing, { borderRadius: Math.max(0, radius - 3) }]} />
      <View style={[s.content, contentStyle]}>{children}</View>
    </>
  );

  return (
    <Animated.View
      style={[
        { borderRadius: radius },
        s.base,
        glow && Platform.OS === "ios" && s.iosGlow,
        !reduceMotion && scale,
        style,
      ]}
    >
      {glow && Platform.OS === "android" ? (
        // Android shadows can't be coloured, so a translucent ring stands in.
        <View pointerEvents="none" style={[s.androidGlow, { borderRadius: radius + 3 }]} />
      ) : null}
      {onPress ? (
        <Pressable
          onPress={onPress}
          onPressIn={() => setHeld(1)}
          onPressOut={() => setHeld(0)}
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          accessibilityHint={accessibilityHint}
        >
          {surface}
        </Pressable>
      ) : (
        <View accessibilityLabel={accessibilityLabel}>{surface}</View>
      )}
    </Animated.View>
  );
}

const s = StyleSheet.create({
  // A solid fill under the gradient gives the iOS shadow a shape to follow.
  base: { backgroundColor: colors.emptyBadgeEdge },
  iosGlow: {
    shadowColor: colors.bubbleAccent,
    shadowOpacity: 0.45,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 0 },
  },
  androidGlow: {
    position: "absolute",
    top: -3,
    bottom: -3,
    left: -3,
    right: -3,
    backgroundColor: colors.bubbleGlowAndroid,
  },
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
  content: { padding: spacing.lg },
});
