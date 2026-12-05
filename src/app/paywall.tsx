import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Body, Button, Title } from "@/components/ui";
import { FREE_LIMITS } from "@/lib/entitlements/freeTier";
import { runPurchase, useFreeTier, type PaywallReason } from "@/lib/entitlements/useFreeTier";
import { colors, radius, spacing } from "@/theme";
import { posthog } from "@/lib/posthog";

/**
 * The upgrade screen, opened over whatever hit a limit.
 *
 * Only shown when the store has no paywall of its own: with RevenueCat
 * configured, `showPaywall` opens RevenueCat's paywall instead. Without a key
 * (web, a build missing its key) Upgrade explains that nothing is for sale.
 */

const HEADLINES: Record<PaywallReason, { title: string; body: string }> = {
  call_limit: {
    title: "You've used your free calls",
    body: `The free plan includes ${FREE_LIMITS.maxCallAttempts} calls. Upgrade to keep dialing.`,
  },
  list_limit: {
    title: "Free plan: 1 lead list",
    body: "Upgrade to create and import as many lead lists as you need.",
  },
  pro_setting: {
    title: "That's a Pro setting",
    body: "Upgrade to choose more attempts per lead, any delay between calls and longer rings.",
  },
  upgrade: {
    title: "Upgrade to Pro",
    body: "Unlimited calls and unlimited lead lists.",
  },
};

const BENEFITS: { icon: keyof typeof Ionicons.glyphMap; text: string }[] = [
  { icon: "call-outline", text: "Unlimited calls" },
  { icon: "albums-outline", text: "Unlimited lead lists" },
  { icon: "options-outline", text: "More attempts, shorter delays, longer rings" },
];

function isReason(value: string | undefined): value is PaywallReason {
  return value === "call_limit" || value === "list_limit" || value === "pro_setting" || value === "upgrade";
}

export default function PaywallScreen() {
  const params = useLocalSearchParams<{ reason?: string }>();
  const reason: PaywallReason = isReason(params.reason) ? params.reason : "upgrade";
  const insets = useSafeAreaInsets();
  const { pro } = useFreeTier();
  const [busy, setBusy] = useState<"buy" | "restore" | null>(null);

  async function run(kind: "buy" | "restore") {
    if (busy) return;
    setBusy(kind);
    const pro = await runPurchase(kind);
    setBusy(null);
    if (pro) {
      posthog?.capture("purchase_completed", {
        purchase_method: kind,
        paywall_reason: reason,
      });
      router.back();
    }
  }

  const headline = HEADLINES[reason];

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={[s.content, { paddingBottom: insets.bottom + spacing.xl }]}
    >
      <View style={s.icon}>
        <Ionicons name="sparkles" size={30} color={colors.primary} />
      </View>
      <Title style={s.center}>{pro ? "You're on Pro" : headline.title}</Title>
      <Body muted style={[s.center, { marginTop: spacing.sm }]}>
        {pro ? "Every limit is lifted." : headline.body}
      </Body>

      <View style={s.benefits}>
        {BENEFITS.map((benefit) => (
          <View key={benefit.text} style={s.benefit}>
            <Ionicons name={benefit.icon} size={18} color={colors.success} />
            <Body>{benefit.text}</Body>
          </View>
        ))}
      </View>

      {pro ? (
        <Button label="Done" onPress={() => router.back()} fullWidth size="lg" />
      ) : (
        <>
          <Button
            label="Upgrade to Pro"
            icon="sparkles"
            onPress={() => void run("buy")}
            loading={busy === "buy"}
            disabled={busy !== null}
            fullWidth
            size="lg"
          />
          <Button
            label="Restore purchase"
            variant="ghost"
            onPress={() => void run("restore")}
            loading={busy === "restore"}
            disabled={busy !== null}
            fullWidth
            style={{ marginTop: spacing.sm }}
          />
          <Button label="Not now" variant="ghost" onPress={() => router.back()} fullWidth />
        </>
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  content: { padding: spacing.xl, paddingTop: spacing.xxl },
  center: { textAlign: "center" },
  icon: {
    alignSelf: "center",
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.primarySoft,
    marginBottom: spacing.lg,
  },
  benefits: {
    marginVertical: spacing.xl,
    padding: spacing.lg,
    gap: spacing.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  benefit: { flexDirection: "row", alignItems: "center", gap: spacing.md },
});
