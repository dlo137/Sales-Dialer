import { Ionicons } from "@expo/vector-icons";
import { useEffect, type ReactNode } from "react";
import { Platform, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";
import { colors } from "@/theme";

/**
 * What a screen shows when it has nothing to show: a glowing icon badge, a
 * title, a line of explanation and, optionally, the caller's own button.
 *
 * `lg` fills a whole screen and sits a little above centre, with a faint halo
 * behind the badge. `md`, the default, is the same look at about 70% with no
 * halo, for cards and inline spots.
 */

type Size = "md" | "lg";

const SIZES = {
  lg: { badge: 104, icon: 42, ringWidth: 2, title: 19, description: 15, titleGap: 20, actionGap: 28, glow: 16 },
  md: { badge: 73, icon: 29, ringWidth: 1.5, title: 16, description: 13, titleGap: 14, actionGap: 20, glow: 11 },
} as const;

const HALO = 190;
const STAGGER_MS = 60;

export function EmptyState({
  icon,
  title,
  description,
  action,
  size = "md",
  style,
}: {
  icon?: keyof typeof Ionicons.glyphMap;
  title: string;
  description?: string;
  action?: ReactNode;
  size?: Size;
  /** Lists pass one when this is their ListEmptyComponent. */
  style?: StyleProp<ViewStyle>;
}) {
  const { width: screenWidth } = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const sz = SIZES[size];
  const lg = size === "lg";

  // One entrance value per row, so they can follow each other in.
  const badgeIn = useSharedValue(reduceMotion ? 1 : 0);
  const titleIn = useSharedValue(reduceMotion ? 1 : 0);
  const descriptionIn = useSharedValue(reduceMotion ? 1 : 0);
  const actionIn = useSharedValue(reduceMotion ? 1 : 0);
  /** The glow's strength, breathing slowly between 0.45 and 0.7. */
  const breathe = useSharedValue(0.6);

  useEffect(() => {
    const rows = [badgeIn, titleIn, descriptionIn, actionIn];
    if (reduceMotion) {
      for (const row of rows) row.set(1);
      breathe.set(0.6);
      return;
    }
    rows.forEach((row, i) => row.set(withDelay(i * STAGGER_MS, withTiming(1, { duration: 360 }))));
    const half = { duration: 1250, easing: Easing.inOut(Easing.sin) };
    breathe.set(withRepeat(withSequence(withTiming(0.7, half), withTiming(0.45, half)), -1));
  }, [reduceMotion, badgeIn, titleIn, descriptionIn, actionIn, breathe]);

  const badgeStyle = useAnimatedStyle(() => ({
    opacity: badgeIn.get(),
    transform: [{ scale: 0.9 + 0.1 * badgeIn.get() }],
  }));
  const titleStyle = useAnimatedStyle(() => ({ opacity: titleIn.get() }));
  const descriptionStyle = useAnimatedStyle(() => ({ opacity: descriptionIn.get() }));
  const actionStyle = useAnimatedStyle(() => ({ opacity: actionIn.get() }));
  const glowStyle = useAnimatedStyle(() =>
    Platform.OS === "ios" ? { shadowOpacity: breathe.get() } : { opacity: breathe.get() },
  );

  const r = sz.badge / 2;

  const content = (
    <View style={s.content}>
      {icon ? (
        <Animated.View
          style={[{ width: sz.badge, height: sz.badge }, badgeStyle]}
          // Decorative: the title says what the screen is.
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {lg ? (
            <View pointerEvents="none" style={[s.centred, { width: HALO, height: HALO, left: r - HALO / 2, top: r - HALO / 2 }]}>
              <Svg width={HALO} height={HALO}>
                <Defs>
                  <RadialGradient id="empty-halo" cx="50%" cy="50%" r="50%">
                    <Stop offset="0" stopColor={colors.bubbleAccent} stopOpacity={0.06} />
                    <Stop offset="1" stopColor={colors.bubbleAccent} stopOpacity={0} />
                  </RadialGradient>
                </Defs>
                <Circle cx={HALO / 2} cy={HALO / 2} r={HALO / 2} fill="url(#empty-halo)" />
              </Svg>
            </View>
          ) : null}

          {Platform.OS === "android" ? (
            // Android shadows can't be coloured, so translucent rings stand in.
            <Animated.View pointerEvents="none" style={[s.fill, glowStyle]}>
              <View style={[s.androidRing, ring(sz.badge + sz.glow * 1.4, r)]} />
              <View style={[s.androidRing, ring(sz.badge + sz.glow * 0.6, r)]} />
            </Animated.View>
          ) : null}

          <Animated.View
            style={[
              s.disc,
              { width: sz.badge, height: sz.badge, borderRadius: r, shadowRadius: sz.glow },
              Platform.OS === "ios" && s.iosGlow,
              Platform.OS === "ios" && glowStyle,
            ]}
          >
            <Svg width={sz.badge} height={sz.badge}>
              <Defs>
                <RadialGradient id={`empty-fill-${size}`} cx="50%" cy="50%" r="50%">
                  <Stop offset="0" stopColor={colors.emptyBadgeCenter} />
                  <Stop offset="1" stopColor={colors.emptyBadgeEdge} />
                </RadialGradient>
              </Defs>
              <Circle
                cx={r}
                cy={r}
                r={r - sz.ringWidth / 2}
                fill={`url(#empty-fill-${size})`}
                stroke={colors.bubbleAccent}
                strokeWidth={sz.ringWidth}
              />
              <Circle cx={r} cy={r} r={r - sz.ringWidth - 4} fill="none" stroke={colors.bubbleAccentFaint} strokeWidth={1} />
            </Svg>
            <View style={[StyleSheet.absoluteFill, s.centredContent]}>
              <Ionicons name={icon} size={sz.icon} color={colors.bubbleAccent} />
            </View>
          </Animated.View>
        </Animated.View>
      ) : null}

      <Animated.Text style={[s.title, { fontSize: sz.title, marginTop: icon ? sz.titleGap : 0 }, titleStyle]}>
        {title}
      </Animated.Text>

      {description ? (
        <Animated.View style={descriptionStyle}>
          <Text
            style={[
              s.description,
              { fontSize: sz.description, lineHeight: sz.description * 1.35 },
              lg && { maxWidth: screenWidth * 0.8 },
            ]}
          >
            {description}
          </Text>
        </Animated.View>
      ) : null}

      {action ? (
        <Animated.View
          style={[
            { marginTop: sz.actionGap },
            // The full-screen button is a wide pill; callers pass fullWidth.
            lg && { width: screenWidth * 0.72 },
            actionStyle,
          ]}
        >
          {action}
        </Animated.View>
      ) : null}
    </View>
  );

  if (!lg) return <View style={[s.md, style]}>{content}</View>;

  // Two spacers in a 2:3 ratio put the content's middle about 40% down the
  // body rather than at dead centre.
  return (
    <View style={[s.lg, style]}>
      <View style={{ flex: 2 }} />
      {content}
      <View style={{ flex: 3 }} />
    </View>
  );
}

/** A circle of diameter `size`, centred on a badge of radius `r`. */
function ring(size: number, r: number) {
  return { width: size, height: size, borderRadius: size / 2, left: r - size / 2, top: r - size / 2 };
}

const s = StyleSheet.create({
  md: { alignItems: "center", justifyContent: "center", paddingVertical: 40, paddingHorizontal: 24 },
  lg: { flex: 1, paddingHorizontal: 24 },
  content: { alignItems: "center" },
  centred: { position: "absolute" },
  centredContent: { alignItems: "center", justifyContent: "center" },
  fill: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  disc: { backgroundColor: colors.emptyBadgeEdge },
  iosGlow: { shadowColor: colors.bubbleAccent, shadowOffset: { width: 0, height: 0 } },
  androidRing: { position: "absolute", backgroundColor: colors.bubbleGlowAndroid },
  title: { color: colors.text, fontWeight: "700", textAlign: "center" },
  description: { color: colors.textMuted, textAlign: "center", marginTop: 8 },
});
