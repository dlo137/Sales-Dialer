import { useEffect, type ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";

/** The home screen circles' entrance: same timing, same stagger. */
const DURATION_MS = 320;
const STAGGER_MS = 40;
/** Past this, everything starts together, so a long list never waits on its tail. */
const MAX_ORDER = 12;

/**
 * Fade in while growing from 85% to full size, as the home screen's circles do.
 *
 * `order` staggers siblings, 40ms apart. Changing `replayKey` plays it again;
 * screens bump it on focus, since a tab stays mounted and would otherwise
 * animate only the first time it's opened. Reduce Motion shows it at once.
 */
export function FadeIn({
  order = 0,
  replayKey,
  enabled = true,
  style,
  children,
}: {
  order?: number;
  replayKey?: number;
  /** Off renders the children as they are, with no wrapper animation. */
  enabled?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const reduceMotion = useReducedMotion();
  const still = reduceMotion || !enabled;
  const appear = useSharedValue(still ? 1 : 0);

  useEffect(() => {
    if (still) {
      appear.set(1);
      return;
    }
    appear.set(0);
    appear.set(
      withDelay(Math.min(order, MAX_ORDER) * STAGGER_MS, withTiming(1, { duration: DURATION_MS })),
    );
  }, [appear, still, order, replayKey]);

  const animated = useAnimatedStyle(() => ({
    opacity: appear.get(),
    transform: [{ scale: 0.85 + 0.15 * appear.get() }],
  }));

  return <Animated.View style={[style, animated]}>{children}</Animated.View>;
}

/** Bumps on every focus of the screen it's used in: pass it as FadeIn's `replayKey`. */
export { useFocusCount } from "./useFocusCount";
