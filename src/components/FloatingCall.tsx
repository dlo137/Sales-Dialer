import { Ionicons } from "@expo/vector-icons";
import { router, usePathname } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  Animated,
  Dimensions,
  PanResponder,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Body } from "@/components/ui";
import { describeCallProvider, getCallProvider } from "@/lib/calling";
import { endingFromMessage } from "@/lib/calling/endings";
import { formatTimer } from "@/lib/format";
import { activeCallSnapshot, type ActiveCallInfo } from "@/services/calls";
import { colors, radius, spacing } from "@/theme";

/**
 * The call, still there after you leave the dialer.
 *
 * A call runs in the app, not on the screen, so walking to a list or a lead
 * mid-call used to leave nothing on screen and no way back except finding the
 * session again. This floats above every screen for as long as the call is up.
 *
 * It reads the attempt row rather than any screen's state, which is what lets
 * it survive the dialer unmounting entirely.
 *
 * Dragging uses PanResponder and the JS Animated API on purpose: it needs no
 * worklets and no Babel plugin, so it cannot fail to animate on a device the
 * way a misconfigured Reanimated build would.
 */

const BUBBLE_WIDTH = 214;
const BUBBLE_HEIGHT = 60;
/** Keeps the bubble from being dragged under the edge of the screen. */
const MARGIN = spacing.md;

export function FloatingCall() {
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const [call, setCall] = useState<ActiveCallInfo | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  /**
   * Re-read from the attempt row, which is the only thing that knows the call
   * is still up.
   *
   * Every second while a call is live, so the timer moves; slower when there is
   * nothing to show, since this runs for the life of the app and the answer is
   * almost always "no call".
   */
  const live = Boolean(call);
  useEffect(() => {
    const tick = () => {
      setCall(activeCallSnapshot());
      setNow(Math.floor(Date.now() / 1000));
    };
    tick();
    const timer = setInterval(tick, live ? 1000 : 3000);
    return () => clearInterval(timer);
  }, [live]);

  const window = Dimensions.get("window");
  const home = useRef({
    x: window.width - BUBBLE_WIDTH - MARGIN,
    y: window.height - BUBBLE_HEIGHT - insets.bottom - 96,
  }).current;

  const position = useRef(new Animated.ValueXY(home)).current;
  const offset = useRef({ x: home.x, y: home.y });

  const responder = useRef(
    PanResponder.create({
      // Only claim the gesture once it is clearly a drag, so a tap still opens
      // the dialer.
      onMoveShouldSetPanResponder: (_event, gesture) =>
        Math.abs(gesture.dx) > 4 || Math.abs(gesture.dy) > 4,
      onPanResponderGrant: () => {
        position.setOffset({ x: offset.current.x, y: offset.current.y });
        position.setValue({ x: 0, y: 0 });
      },
      onPanResponderMove: Animated.event([null, { dx: position.x, dy: position.y }], {
        useNativeDriver: false,
      }),
      onPanResponderRelease: (_event, gesture) => {
        position.flattenOffset();

        // Clamped on release rather than during the drag, so the bubble cannot
        // be lost off the edge of the screen.
        const next = {
          x: Math.min(
            Math.max(MARGIN, offset.current.x + gesture.dx),
            window.width - BUBBLE_WIDTH - MARGIN,
          ),
          y: Math.min(
            Math.max(insets.top + MARGIN, offset.current.y + gesture.dy),
            window.height - BUBBLE_HEIGHT - insets.bottom - MARGIN,
          ),
        };

        offset.current = next;
        Animated.spring(position, {
          toValue: next,
          useNativeDriver: false,
          friction: 8,
        }).start();
      },
    }),
  ).current;

  // Nothing to show, or the dialer is already showing it in full.
  if (!call) return null;
  if (pathname.startsWith("/dial/")) return null;
  // The OS dialer owns its own call and the app is in the background for it.
  if (call.provider !== "twilio" || !describeCallProvider().inApp) return null;

  const ending = call.endedAt ? endingFromMessage(call.errorMessage) : null;
  const status = (call.providerStatus ?? "").toLowerCase();

  const label = call.endedAt
    ? (ending?.label ?? "Call ended")
    : status.includes("connected") || call.answeredAt
      ? "Connected"
      : status.includes("ringing")
        ? "Ringing…"
        : "Calling…";

  const tone = call.endedAt
    ? (ending?.fault ? colors.danger : colors.textMuted)
    : call.answeredAt
      ? colors.success
      : colors.warning;

  const seconds = call.answeredAt
    ? Math.max(0, (call.endedAt ?? now) - call.answeredAt)
    : Math.max(0, (call.endedAt ?? now) - call.startedAt);

  return (
    <Animated.View
      style={[s.bubble, { borderColor: tone, transform: position.getTranslateTransform() }]}
      {...responder.panHandlers}
    >
      <Pressable
        onPress={() => {
          if (call.sessionId) router.push(`/dial/${call.sessionId}`);
          else router.push(`/lead/${call.leadId}`);
        }}
        style={s.body}
        accessibilityLabel={`${label}, ${call.name}. Tap to return to the call.`}
      >
        <View style={[s.dot, { backgroundColor: tone }]} />
        <View style={{ flex: 1 }}>
          <Body style={{ fontSize: 13, fontWeight: "700" }} numberOfLines={1}>
            {call.name}
          </Body>
          <Body faint style={{ fontSize: 11 }} numberOfLines={1}>
            {label} · {formatTimer(seconds)}
          </Body>
        </View>
      </Pressable>

      <Pressable
        onPress={() => void getCallProvider().endCall()}
        hitSlop={8}
        style={[s.hangUp, Boolean(call.endedAt) && { opacity: 0.35 }]}
        disabled={Boolean(call.endedAt)}
        accessibilityLabel="Hang up"
      >
        <Ionicons name="call" size={16} color="#FFFFFF" />
      </Pressable>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  bubble: {
    position: "absolute",
    top: 0,
    left: 0,
    width: BUBBLE_WIDTH,
    height: BUBBLE_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.sm,
    gap: spacing.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    backgroundColor: colors.surfaceRaised,
    shadowColor: "#000",
    shadowOpacity: 0.3,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  body: { flex: 1, flexDirection: "row", alignItems: "center", gap: spacing.sm },
  dot: { width: 9, height: 9, borderRadius: 5 },
  hangUp: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.danger,
    transform: [{ rotate: "135deg" }],
  },
});
