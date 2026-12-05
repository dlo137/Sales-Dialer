import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { Animated, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Button } from "@/components/ui";
import { FREE_LIMITS, setDevPlan, type DevPlan } from "@/lib/entitlements/freeTier";
import { manageSubscription, showPaywall } from "@/lib/entitlements/useFreeTier";
import { colors, radius, spacing } from "@/theme";

/**
 * The plan change the user asked for: an upgrade, a downgrade (which goes
 * through the store's subscription screen), or a development-only override.
 */
export type PlanChange = { kind: "upgrade" } | { kind: "downgrade" } | { kind: "dev"; to: DevPlan };

const STORE_NAME = Platform.OS === "ios" ? "the App Store" : "Google Play";

type Copy = {
  icon: keyof typeof Ionicons.glyphMap;
  tint: string;
  title: string;
  body: string;
  confirm: string;
  cancel: string;
};

function copyFor(change: PlanChange): Copy {
  switch (change.kind) {
    case "upgrade":
      return {
        icon: "sparkles",
        tint: colors.gold,
        title: "Upgrade to Pro?",
        body: "Unlimited calls and lead lists, more attempts per lead, shorter delays and longer rings.",
        confirm: "Continue",
        cancel: "Not now",
      };
    case "downgrade":
      return {
        icon: "arrow-down-circle-outline",
        tint: colors.warning,
        title: "Downgrade to Free?",
        body:
          `You'll keep Pro until the end of the period you've paid for, then go back to ` +
          `${FREE_LIMITS.maxCallAttempts} free calls and ${FREE_LIMITS.maxLists} lead list. ` +
          `Subscriptions are cancelled through ${STORE_NAME}, so this opens your subscription settings.`,
        confirm: "Manage subscription",
        cancel: "Keep Pro",
      };
    case "dev": {
      const target = change.to === "pro" ? "Pro" : change.to === "free" ? "Free" : "your real plan";
      return {
        icon: "construct-outline",
        tint: colors.bubbleAccent,
        title: change.to ? `Switch to ${target} for testing?` : "Use your real plan?",
        body:
          "Development only. This phone changes right away. Your server profile keeps the plan " +
          "RevenueCat reports; buy or restore through Upgrade to change that.",
        confirm: "Switch",
        cancel: "Cancel",
      };
    }
  }
}

/** How long the "Switched" check shows before the dev popup closes. */
const DONE_MS = 700;

/**
 * Asks before the plan changes. Keep it mounted and pass `change` to open it.
 *
 * The upgrade and downgrade both hand over to a store sheet (the paywall,
 * subscription settings). iOS can't present one while this popup is still
 * closing, so the hand-over waits for the popup to be fully gone; Android
 * closes its dialog at once.
 */
export function PlanChangeModal({ change, onClose }: { change: PlanChange | null; onClose: () => void }) {
  // The last change, so the text stays put while the popup fades out.
  const [shown, setShown] = useState<PlanChange | null>(change);
  const [done, setDone] = useState(false);
  const afterClose = useRef<(() => void) | null>(null);
  const [scale] = useState(() => new Animated.Value(0.92));

  // A new request replaces the text and clears the last "Switched".
  if (change && change !== shown) {
    setShown(change);
    setDone(false);
  }

  useEffect(() => {
    if (!change) return;
    scale.setValue(0.92);
    Animated.spring(scale, { toValue: 1, friction: 7, tension: 90, useNativeDriver: true }).start();
  }, [change, scale]);

  function runAfterClose() {
    const next = afterClose.current;
    afterClose.current = null;
    next?.();
  }

  function closeThen(action: () => void) {
    afterClose.current = action;
    onClose();
    if (Platform.OS !== "ios") runAfterClose();
  }

  function confirm() {
    if (!shown || done) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    switch (shown.kind) {
      case "upgrade":
        closeThen(() => showPaywall("upgrade"));
        return;
      case "downgrade":
        closeThen(() => void manageSubscription());
        return;
      case "dev":
        setDevPlan(shown.to);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setDone(true);
        setTimeout(onClose, DONE_MS);
        return;
    }
  }

  const copy = shown ? copyFor(shown) : null;

  return (
    <Modal
      visible={change !== null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        if (!done) onClose();
      }}
      onDismiss={runAfterClose}
    >
      <Pressable
        style={s.backdrop}
        onPress={() => {
          if (!done) onClose();
        }}
        accessibilityLabel="Close"
      >
        {copy ? (
          <Animated.View style={[s.card, { transform: [{ scale }] }]}>
            {/* Taps on the card stay on the card. */}
            <Pressable accessible={false}>
              <View style={[s.icon, { borderColor: done ? colors.success : copy.tint }]}>
                <Ionicons
                  name={done ? "checkmark" : copy.icon}
                  size={26}
                  color={done ? colors.success : copy.tint}
                />
              </View>
              <Text style={s.title} accessibilityRole="header">
                {done ? "Switched" : copy.title}
              </Text>
              <Text style={s.body}>{done ? "Settings now shows the new plan." : copy.body}</Text>
              <View style={s.actions}>
                <Button label={copy.confirm} onPress={confirm} disabled={done} fullWidth size="lg" />
                <Button label={copy.cancel} variant="ghost" onPress={onClose} disabled={done} fullWidth />
              </View>
            </Pressable>
          </Animated.View>
        ) : null}
      </Pressable>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    justifyContent: "center",
    padding: spacing.xl,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.xl,
  },
  icon: {
    alignSelf: "center",
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: spacing.md,
  },
  title: { color: colors.text, fontSize: 20, fontWeight: "700", textAlign: "center" },
  body: {
    color: colors.textMuted,
    fontSize: 15,
    lineHeight: 21,
    textAlign: "center",
    marginTop: spacing.sm,
  },
  actions: { marginTop: spacing.lg, gap: spacing.xs },
});
