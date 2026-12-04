import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Body, Button, Title } from "@/components/ui";
import { FREE_LIMITS, setCachedEntitlement } from "@/lib/entitlements/freeTier";
import { getEntitlementProvider, type PurchaseResult } from "@/lib/entitlements/provider";
import { useFreeTier, type PaywallReason } from "@/lib/entitlements/useFreeTier";
import { colors, radius, spacing } from "@/theme";

/**
 * The upgrade screen, opened over whatever hit a limit.
 *
 * Buying and restoring go through the entitlement provider. No store is
 * connected yet, so for now both explain that and change nothing.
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
    let result: PurchaseResult;
    try {
      const provider = getEntitlementProvider();
      result = kind === "buy" ? await provider.purchase() : await provider.restore();
    } catch {
      result = { ok: false, code: "failed", message: "Something went wrong. Please try again." };
    } finally {
      setBusy(null);
    }

    if (!result.ok) {
      if (result.code !== "cancelled") Alert.alert(kind === "buy" ? "Upgrade" : "Restore", result.message);
      return;
    }
    // Lifts every limit at once: the screens listening re-render.
    setCachedEntitlement(result.pro);
    if (result.pro) {
      router.back();
    } else {
      Alert.alert("Nothing to restore", "No previous purchase was found for this account.");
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
