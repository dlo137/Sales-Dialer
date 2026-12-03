import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";
import { colors } from "@/theme";

/**
 * Today's call outcomes as a cluster of circles.
 *
 * Positions are fixed by hand rather than packed, so the cluster never moves
 * when a count changes: every value below is a fraction of the container's
 * width W, with cx/cy the centre and d the diameter. Size belongs to the slot,
 * not the count.
 */

export type BubbleKey =
  | "dnc"
  | "followUps"
  | "booked"
  | "callsToday"
  | "totalLeads"
  | "completed"
  | "rejects"
  | "noAnswer"
  | "voicemail";

type Emphasis = "hero" | "glow" | "normal" | "low";

type Slot = {
  cx: number;
  cy: number;
  d: number;
  chevron: boolean;
  emphasis: Emphasis;
  label: string;
  /** Mount order: hero first, then outward. */
  order: number;
};

/** Container height as a multiple of its width. */
const HEIGHT_RATIO = 1.36;

export const BUBBLE_LAYOUT: Record<BubbleKey, Slot> = {
  dnc: { cx: 0.46, cy: 0.095, d: 0.19, chevron: false, emphasis: "low", label: "DNC", order: 6 },
  followUps: { cx: 0.21, cy: 0.23, d: 0.34, chevron: true, emphasis: "normal", label: "Follow-ups", order: 2 },
  booked: { cx: 0.72, cy: 0.23, d: 0.36, chevron: true, emphasis: "glow", label: "Booked", order: 1 },
  callsToday: { cx: 0.11, cy: 0.62, d: 0.2, chevron: false, emphasis: "low", label: "Calls today", order: 7 },
  totalLeads: { cx: 0.45, cy: 0.62, d: 0.45, chevron: false, emphasis: "hero", label: "Total leads", order: 0 },
  completed: { cx: 0.82, cy: 0.66, d: 0.27, chevron: true, emphasis: "normal", label: "Completed", order: 3 },
  rejects: { cx: 0.2, cy: 1.0, d: 0.33, chevron: true, emphasis: "normal", label: "Rejects", order: 5 },
  noAnswer: { cx: 0.72, cy: 1.04, d: 0.36, chevron: true, emphasis: "normal", label: "No answer", order: 4 },
  voicemail: { cx: 0.46, cy: 1.245, d: 0.21, chevron: false, emphasis: "low", label: "Voicemail", order: 8 },
};

const BUBBLE_KEYS = Object.keys(BUBBLE_LAYOUT) as BubbleKey[];

export type BubbleData = {
  count: number;
  /** Omit for display-only bubbles. */
  onPress?: () => void;
  accessibilityLabel: string;
};

export type OutcomeBubblesProps = {
  bubbles: Record<BubbleKey, BubbleData>;
  /** Line under the hero's label: "Tap to start dialing", "List finished", ... */
  heroSubtitle: string;
};

export function OutcomeBubbles({ bubbles, heroSubtitle }: OutcomeBubblesProps) {
  const [width, setWidth] = useState(0);

  function onLayout(event: LayoutChangeEvent) {
    const next = Math.round(event.nativeEvent.layout.width);
    if (next !== width) setWidth(next);
  }

  return (
    // aspectRatio reserves the height before the first measurement, so the
    // content below never jumps when the bubbles appear.
    <View style={s.container} onLayout={onLayout}>
      {width > 0
        ? BUBBLE_KEYS.map((key) => (
            <Bubble
              key={key}
              id={key}
              slot={BUBBLE_LAYOUT[key]}
              width={width}
              data={bubbles[key]}
              subtitle={key === "totalLeads" ? heroSubtitle : undefined}
            />
          ))
        : null}
    </View>
  );
}

const STAGGER_MS = 40;

function Bubble({
  id,
  slot,
  width,
  data,
  subtitle,
}: {
  id: BubbleKey;
  slot: Slot;
  width: number;
  data: BubbleData;
  subtitle?: string;
}) {
  const reduceMotion = useReducedMotion();
  const d = slot.d * width;
  const empty = data.count === 0;
  const glows = !empty && (slot.emphasis === "hero" || slot.emphasis === "glow");

  const appear = useSharedValue(reduceMotion ? 1 : 0);
  const press = useSharedValue(1);

  useEffect(() => {
    if (reduceMotion) {
      appear.set(1);
      return;
    }
    appear.set(withDelay(slot.order * STAGGER_MS, withTiming(1, { duration: 320 })));
  }, [appear, reduceMotion, slot.order]);

  const restOpacity = empty ? 0.5 : 1;
  const animated = useAnimatedStyle(() => ({
    opacity: appear.get() * restOpacity,
    transform: [{ scale: (0.85 + 0.15 * appear.get()) * press.get() }],
  }));

  const ringWidth = slot.emphasis === "hero" ? 3 : 1.75;
  const ringColor = slot.emphasis === "low" ? colors.bubbleAccentDim : colors.bubbleAccent;
  const r = d / 2;
  const labelScale = slot.emphasis === "low" ? 0.85 : 1;
  const gradientId = `bubble-fill-${id}`;

  const body = (
    <>
      {glows && Platform.OS === "android" ? (
        // Android elevation can't be coloured, so translucent rings stand in.
        <>
          <View pointerEvents="none" style={[s.androidGlow, ring(d + (slot.emphasis === "hero" ? 22 : 14))]} />
          <View pointerEvents="none" style={[s.androidGlow, ring(d + (slot.emphasis === "hero" ? 10 : 6))]} />
        </>
      ) : null}

      <View
        style={[
          s.disc,
          { width: d, height: d, borderRadius: r },
          glows && Platform.OS === "ios"
            ? {
                shadowColor: colors.bubbleAccent,
                shadowOpacity: slot.emphasis === "hero" ? 0.6 : 0.45,
                shadowRadius: slot.emphasis === "hero" ? 18 : 12,
                shadowOffset: { width: 0, height: 0 },
              }
            : null,
        ]}
      >
        <Svg width={d} height={d}>
          <Defs>
            <RadialGradient id={gradientId} cx="50%" cy="45%" r="55%">
              <Stop
                offset="0"
                stopColor={slot.emphasis === "glow" ? colors.bubbleFillCenterLit : colors.bubbleFillCenter}
              />
              <Stop offset="1" stopColor={colors.bubbleFillEdge} />
            </RadialGradient>
          </Defs>
          <Circle cx={r} cy={r} r={r - ringWidth / 2} fill={`url(#${gradientId})`} stroke={ringColor} strokeWidth={ringWidth} />
          <Circle cx={r} cy={r} r={r - ringWidth - 4} fill="none" stroke={colors.bubbleAccentFaint} strokeWidth={1} />
        </Svg>

        <View style={[StyleSheet.absoluteFill, s.content, { paddingHorizontal: d * 0.14 }]} pointerEvents="none">
          <Text style={[s.count, { fontSize: d * 0.3 }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>
            {data.count.toLocaleString()}
          </Text>
          <Text
            style={[s.label, { fontSize: Math.max(9, d * 0.075) * labelScale }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.6}
          >
            {slot.label.toUpperCase()}
          </Text>
          {subtitle ? (
            <Text style={[s.subtitle, { fontSize: Math.max(10, d * 0.06) }]} numberOfLines={1} adjustsFontSizeToFit>
              {subtitle}
            </Text>
          ) : null}
          {slot.chevron ? (
            <Ionicons name="chevron-down" size={Math.max(12, d * 0.08)} color={colors.bubbleAccent} />
          ) : null}
        </View>
      </View>
    </>
  );

  const position = {
    left: slot.cx * width - r,
    top: slot.cy * width - r,
    width: d,
    height: d,
  };

  return (
    <Animated.View style={[s.slot, position, animated]}>
      {data.onPress ? (
        <Pressable
          onPress={data.onPress}
          onPressIn={() => {
            press.set(reduceMotion ? 0.95 : withSpring(0.95, { damping: 15, stiffness: 300 }));
          }}
          onPressOut={() => {
            press.set(reduceMotion ? 1 : withSpring(1, { damping: 15, stiffness: 300 }));
          }}
          accessibilityRole="button"
          accessibilityLabel={data.accessibilityLabel}
          style={s.fill}
        >
          {body}
        </Pressable>
      ) : (
        <View accessible accessibilityRole="text" accessibilityLabel={data.accessibilityLabel} style={s.fill}>
          {body}
        </View>
      )}
    </Animated.View>
  );
}

/** A circle of diameter `size`, centred on its parent. */
function ring(size: number) {
  return { width: size, height: size, borderRadius: size / 2 };
}

const s = StyleSheet.create({
  container: { width: "100%", aspectRatio: 1 / HEIGHT_RATIO },
  slot: { position: "absolute" },
  fill: { flex: 1, alignItems: "center", justifyContent: "center" },
  disc: { backgroundColor: colors.bubbleFillEdge },
  androidGlow: { position: "absolute", backgroundColor: colors.bubbleGlowAndroid },
  content: { alignItems: "center", justifyContent: "center" },
  count: { color: colors.text, fontWeight: "800", fontVariant: ["tabular-nums"] },
  label: { color: colors.bubbleLabel, fontWeight: "600", letterSpacing: 1.5, marginTop: 2 },
  subtitle: { color: colors.bubbleAccent, fontWeight: "600", marginTop: 3 },
});
