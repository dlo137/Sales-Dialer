import { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { formatTimer } from "@/lib/format";
import { colors, spacing, type } from "@/theme";
import { hud } from "./surfaces";

/** How the waveform moves: talking, waiting for an answer, or nothing at all. */
export type WaveMode = "active" | "pulse" | "flat";

const BARS = 9;
const BAR_WIDTH = 3;
const BAR_GAP = 4;
const MAX_HEIGHT = 36;
const MIN_HEIGHT = 4;
/** The resting shape, also what reduced motion shows while a call is live. */
const SHAPE = [0.35, 0.6, 0.9, 0.55, 1, 0.7, 0.45, 0.8, 0.4];

/** "CALL TIMER" over a big MM:SS, with the waveform beside it. */
export function CallTimer({ seconds, wave }: { seconds: number; wave: WaveMode }) {
  return (
    <View style={{ flex: 1 }}>
      <Text style={hud.capsLabel}>CALL TIMER</Text>
      <View style={s.row}>
        <Text
          style={s.timer}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.6}
          accessibilityLabel={`Call time ${formatTimer(seconds)}`}
        >
          {formatTimer(seconds)}
        </Text>
        <Waveform mode={wave} />
      </View>
    </View>
  );
}

/**
 * Nine cyan bars. They move while connected, breathe gently while ringing or
 * dialing, and lie flat and dim otherwise. Reduced motion freezes them.
 */
export function Waveform({ mode }: { mode: WaveMode }) {
  const reduceMotion = useReducedMotion();
  /** One clock for every bar, so they move as a wave rather than at random. */
  const clock = useSharedValue(0);

  useEffect(() => {
    if (reduceMotion || mode === "flat") {
      clock.set(0);
      return;
    }
    clock.set(0);
    clock.set(
      withRepeat(withTiming(1, { duration: mode === "active" ? 900 : 1600, easing: Easing.linear }), -1, false),
    );
  }, [mode, reduceMotion, clock]);

  return (
    <View
      style={[s.wave, mode === "flat" && { opacity: 0.35 }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {SHAPE.slice(0, BARS).map((shape, i) => (
        <Bar key={i} index={i} shape={shape} mode={mode} still={reduceMotion} clock={clock} />
      ))}
    </View>
  );
}

function Bar({
  index,
  shape,
  mode,
  still,
  clock,
}: {
  index: number;
  shape: number;
  mode: WaveMode;
  still: boolean;
  clock: SharedValue<number>;
}) {
  const style = useAnimatedStyle(() => {
    if (mode === "flat") return { height: MIN_HEIGHT };
    if (still) return { height: MIN_HEIGHT + (MAX_HEIGHT - MIN_HEIGHT) * shape * (mode === "active" ? 1 : 0.35) };

    const t = clock.get() * Math.PI * 2;
    if (mode === "pulse") {
      // Every bar together, small and slow: something is happening, nobody's talking yet.
      const swell = 0.5 + 0.5 * Math.sin(t);
      return { height: MIN_HEIGHT + (MAX_HEIGHT - MIN_HEIGHT) * shape * (0.15 + 0.2 * swell) };
    }
    // Each bar a step behind the one before, so the motion travels across.
    const swing = Math.abs(Math.sin(t + index * 0.7));
    return { height: MIN_HEIGHT + (MAX_HEIGHT - MIN_HEIGHT) * (0.25 + 0.75 * swing * shape) };
  });

  return <Animated.View style={[s.bar, style]} />;
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md, marginTop: 2 },
  timer: { color: colors.text, fontSize: 46, fontWeight: "900", flexShrink: 1, ...type.tabular },
  wave: { flexDirection: "row", alignItems: "center", gap: BAR_GAP, height: MAX_HEIGHT },
  bar: { width: BAR_WIDTH, borderRadius: BAR_WIDTH / 2, backgroundColor: colors.bubbleAccent },
});
