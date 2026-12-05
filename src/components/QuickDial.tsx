import { Ionicons } from "@expo/vector-icons";
import { ensureCallerIdOrPrompt, promptCallerIdVerification } from "@/lib/callerId/prompt";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { CallButton } from "@/components/dialpad/CallButton";
import { FadeIn } from "@/components/FadeIn";
import { posthog } from "@/config/posthog";
import { DialKey } from "@/components/dialpad/DialKey";
import { DIAL_KEYS } from "@/components/dialpad/keys";
import { NUMBER_ROW_HEIGHT, NumberDisplay, PROMPT_HEIGHT } from "@/components/dialpad/NumberDisplay";
import { useQuery } from "@/lib/use-query";
import { formatAsYouType } from "@/lib/phone";
import { checkCallAllowed } from "@/lib/entitlements/freeTier";
import { showPaywall } from "@/lib/entitlements/useFreeTier";
import { dialNumber, endQuickDial } from "@/services/calls";
import { getSettings } from "@/services/settings";
import { colors, spacing } from "@/theme";

/**
 * Calling a number that is not in a list, from a phone-style keypad.
 *
 * Everything else in the app dials a lead, which is what makes attempts and
 * history worth keeping. This is for the number someone reads out mid-session:
 * it goes through the same provider and the same Do Not Call check, but writes
 * no attempt row, because there is no lead for one to belong to. The screen
 * says so rather than leaving it to be discovered later.
 *
 * Full-screen (the Dial tab) it sizes itself to the height it's given, so it
 * never scrolls. Compact (inline, or whenever there's an `onClose`) it keeps
 * the keys short and lets its parent scroll.
 */

/** Longer than any real number, international prefix included. */
const MAX_LENGTH = 20;

/** Space between the number and the pad, and between the pad and Call, at minimum. */
const DISPLAY_GAP = spacing.lg;
const CALL_GAP = spacing.xl;
const NOTE_HEIGHT = 40;

type Size = { width: number; height: number };

/**
 * Key and Call button sizes for the space available. Keys start wide (height
 * 0.75 of width) and give up height, down to 0.55, before anything else does;
 * only then does Call drop from 56 to 48.
 */
function layoutFor(size: Size, compact: boolean) {
  const gridWidth = size.width * (1 - 0.075 * 2);
  const colGap = gridWidth * 0.055;
  const rowGap = colGap * 1.2;
  const keyWidth = (gridWidth - colGap * 2) / 3;

  const tallest = keyWidth * 0.75;
  const shortest = keyWidth * 0.55;
  if (compact) return { gridWidth, colGap, rowGap, keyWidth, keyHeight: shortest, callHeight: 48 };

  const fixed = PROMPT_HEIGHT + NUMBER_ROW_HEIGHT + DISPLAY_GAP + CALL_GAP + NOTE_HEIGHT;
  const fit = (callHeight: number) => (size.height - fixed - callHeight - rowGap * 3) / 4;

  let callHeight = 56;
  let keyHeight = Math.min(tallest, fit(callHeight));
  if (keyHeight < shortest) {
    callHeight = 48;
    keyHeight = Math.max(shortest, Math.min(tallest, fit(callHeight)));
  }
  return { gridWidth, colGap, rowGap, keyWidth, keyHeight, callHeight };
}

export function QuickDial({
  onClose,
  compact,
  entranceKey,
}: {
  onClose?: () => void;
  compact?: boolean;
  /**
   * Set to play the home circles' fade-in on the pad, replayed whenever it
   * changes (the Dial tab bumps it on focus). Left unset, nothing animates.
   */
  entranceKey?: number;
}) {
  const animate = entranceKey !== undefined;
  const isCompact = compact ?? onClose !== undefined;

  const [number, setNumber] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [size, setSize] = useState<Size | null>(null);
  const { data: settings } = useQuery(() => getSettings());

  function tick(style = Haptics.ImpactFeedbackStyle.Light) {
    if (settings.hapticsEnabled) void Haptics.impactAsync(style).catch(() => {});
  }

  function press(char: string) {
    if (live || number.length >= MAX_LENGTH) return;
    // "+" only means anything at the very start of a number.
    if (char === "+" && number.length > 0) return;
    setNumber((current) => current + char);
  }

  function backspace() {
    tick();
    setNumber((current) => current.slice(0, -1));
  }

  function clear() {
    tick(Haptics.ImpactFeedbackStyle.Medium);
    setNumber("");
  }

  async function paste() {
    if (live) return;
    const text = await Clipboard.getStringAsync();
    // Keep what a keypad could have typed; drop spaces, dashes, brackets.
    const cleaned = text.replace(/[^\d*#+]/g, "").replace(/(?!^)\+/g, "").slice(0, MAX_LENGTH);
    if (cleaned) {
      tick(Haptics.ImpactFeedbackStyle.Medium);
      setNumber(cleaned);
    }
  }

  async function call() {
    tick(Haptics.ImpactFeedbackStyle.Heavy);
    if (!checkCallAllowed().allowed) {
      showPaywall("call_limit");
      return;
    }
    if (!ensureCallerIdOrPrompt()) return;
    setBusy(true);
    setStatus(null);

    let ended = false;
    const result = await dialNumber(number, (update) => {
      if (update.providerStatus) setStatus(update.providerStatus);
      // However the call ends (their side, or never connecting), the keypad
      // comes back empty and ready for the next number.
      if (update.endedAt) {
        ended = true;
        reset();
      }
    });

    setBusy(false);

    // A number that couldn't be called at all stays, so it can be corrected.
    if (!result.ok) {
      if (result.code === "call_limit") showPaywall("call_limit");
      else if (result.code === "caller_id_unverified") promptCallerIdVerification();
      else Alert.alert("Cannot call", result.message);
      return;
    }

    posthog?.capture("quick_dial_started", {
      presentation: isCompact ? "compact" : "full_screen",
    });

    // The call may already have ended before dialNumber returned.
    if (ended) return;
    setLive(true);
    setStatus("ringing");
  }

  async function hangUp() {
    tick(Haptics.ImpactFeedbackStyle.Heavy);
    await endQuickDial();
    reset();
  }

  /** Back to an empty keypad after a call. */
  function reset() {
    setLive(false);
    setStatus(null);
    setNumber("");
  }

  const shown = formatAsYouType(number);
  const canCall = live || (!busy && number.replace(/\D/g, "").length > 0);
  const layout = size ? layoutFor(size, isCompact) : null;

  return (
    <View
      style={isCompact ? s.compact : s.screen}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        if (!size || size.width !== width || (!isCompact && size.height !== height)) setSize({ width, height });
      }}
    >
      {onClose ? (
        <Pressable onPress={onClose} hitSlop={12} style={s.close} accessibilityRole="button" accessibilityLabel="Close the dialer">
          <Ionicons name="close" size={20} color={colors.textFaint} />
        </Pressable>
      ) : null}

      {layout ? (
        <View style={{ width: layout.gridWidth, alignSelf: "center", flex: isCompact ? undefined : 1 }}>
          {/* Full-screen, the number takes whatever height the keys don't use and
              sits in the middle of it, with at least DISPLAY_GAP below. */}
          <FadeIn
            order={0}
            replayKey={entranceKey}
            enabled={animate}
            style={isCompact ? { marginBottom: DISPLAY_GAP } : s.displayArea}
          >
            <NumberDisplay
              shown={shown}
              prompt={live ? (status === "connected" ? "Connected" : "Calling…") : "Enter a phone number"}
              promptTone={live ? "live" : "muted"}
              canDelete={number.length > 0 && !live}
              fontSize={isCompact ? 28 : 36}
              onBackspace={backspace}
              onClear={clear}
              onPaste={() => void paste()}
            />
          </FadeIn>

          <View style={{ gap: layout.rowGap }}>
            {[0, 1, 2, 3].map((row) => (
              <View key={row} style={[s.row, { gap: layout.colGap }]}>
                {DIAL_KEYS.slice(row * 3, row * 3 + 3).map((def, col) => (
                  <FadeIn key={def.digit} order={1 + row * 3 + col} replayKey={entranceKey} enabled={animate}>
                    <DialKey
                      def={def}
                      width={layout.keyWidth}
                      height={layout.keyHeight}
                      disabled={live}
                      onPressIn={() => tick()}
                      onPress={() => press(def.digit)}
                      onLongPress={def.digit === "0" ? () => press("+") : undefined}
                    />
                  </FadeIn>
                ))}
              </View>
            ))}
          </View>

          <View style={{ height: CALL_GAP }} />

          <FadeIn order={13} replayKey={entranceKey} enabled={animate}>
            <CallButton
              height={layout.callHeight}
              live={live}
              disabled={!canCall}
              busy={busy}
              number={shown}
              onPress={() => void (live ? hangUp() : call())}
            />
          </FadeIn>

          <Text style={s.note}>
            Not saved to a list — no attempt or history is recorded. Do Not Call numbers are still blocked.
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1 },
  compact: { paddingVertical: spacing.md },
  close: { position: "absolute", top: 0, right: spacing.sm, zIndex: 1 },
  displayArea: {
    flex: 1,
    justifyContent: "center",
    minHeight: PROMPT_HEIGHT + NUMBER_ROW_HEIGHT + DISPLAY_GAP,
  },
  row: { flexDirection: "row" },
  note: {
    height: NOTE_HEIGHT,
    paddingTop: spacing.sm,
    fontSize: 11,
    lineHeight: 15,
    color: colors.textFaint,
    textAlign: "center",
  },
});
