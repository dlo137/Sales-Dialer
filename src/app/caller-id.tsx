import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Body, Button, Title } from "@/components/ui";
import { useCallerId } from "@/lib/callerId/useCallerId";
import { formatPhoneForDisplay } from "@/lib/phone";
import { refreshCallerId, startCallerIdVerification } from "@/services/callerId";
import { colors, radius, spacing } from "@/theme";

/**
 * Verify the profile number as the caller ID.
 *
 * The number is the profile's and can't be typed here; "Use a different
 * number" goes to the profile number screen. Verify asks Twilio to call it
 * and shows the code to type, large, for the whole call: the call usually
 * rings this same phone, so the code has to stay readable while answering.
 * The status is polled until Twilio reports back, for up to 2 minutes.
 */

const POLL_MS = 3000;
const TIMEOUT_MS = 2 * 60 * 1000;

type Phase =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "pending"; code: string; deadline: number }
  | { kind: "verified" }
  | { kind: "failed"; title: string; message: string; canRetry: boolean };

function spaced(code: string): string {
  return code.split("").join(" ");
}

export default function CallerIdScreen() {
  const params = useLocalSearchParams<{ onboarding?: string }>();
  const onboarding = params.onboarding === "1";
  const insets = useSafeAreaInsets();
  const callerId = useCallerId();
  const number = callerId.profilePhone ? formatPhoneForDisplay(callerId.profilePhone) : null;

  const [phase, setPhase] = useState<Phase>(() =>
    callerId.status === "verified" ? { kind: "verified" } : { kind: "idle" },
  );
  const [secondsLeft, setSecondsLeft] = useState(0);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  // What the server says now, in case it changed since the last visit.
  useEffect(() => {
    void refreshCallerId().then((result) => {
      if (!mounted.current || !result.ok) return;
      if (result.data.status === "verified" && result.data.phoneE164 === callerId.profilePhone) {
        setPhase((current) => (current.kind === "idle" ? { kind: "verified" } : current));
      }
    });
    // Once, on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll while Twilio's call is under way.
  useEffect(() => {
    if (phase.kind !== "pending") return;
    const timer = setInterval(() => {
      const left = Math.max(0, Math.ceil((phase.deadline - Date.now()) / 1000));
      setSecondsLeft(left);
      if (left === 0) {
        setPhase({
          kind: "failed",
          title: "Didn't go through",
          message: "Twilio's call wasn't confirmed in time. Make sure you answer and type the code, then try again.",
          canRetry: true,
        });
        return;
      }
      void refreshCallerId().then((result) => {
        if (!mounted.current || !result.ok) return;
        if (result.data.status === "verified") setPhase({ kind: "verified" });
        else if (result.data.status === "failed") {
          setPhase({
            kind: "failed",
            title: "Verification failed",
            message: "The code wasn't entered, or was entered wrong. Try again and type it when Twilio asks.",
            canRetry: true,
          });
        }
      });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [phase]);

  const verify = useCallback(async () => {
    setPhase({ kind: "starting" });
    const result = await startCallerIdVerification();
    if (!mounted.current) return;
    if (result.ok) {
      if (result.status === "verified") setPhase({ kind: "verified" });
      else {
        setSecondsLeft(TIMEOUT_MS / 1000);
        setPhase({ kind: "pending", code: result.validationCode, deadline: Date.now() + TIMEOUT_MS });
      }
      return;
    }
    const titles: Record<string, string> = {
      in_use: "Number already in use",
      shared_number: "Can't use this number",
      rate_limited: "Too many tries",
      no_profile_phone: "Add your number first",
    };
    setPhase({
      kind: "failed",
      title: titles[result.code] ?? "Couldn't start verification",
      message: result.message,
      canRetry: result.code !== "shared_number" && result.code !== "rate_limited",
    });
  }, []);

  const finish = useCallback(() => {
    // Onboarding opens this over the home screen, so both ways go back to it.
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, []);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={[s.content, { paddingTop: insets.top + spacing.lg, paddingBottom: insets.bottom + spacing.xl }]}
    >
      <View style={s.topBar}>
        {phase.kind !== "verified" ? (
          <Pressable onPress={finish} hitSlop={12} accessibilityRole="button">
            <Text style={s.topAction}>{onboarding ? "Skip" : "Close"}</Text>
          </Pressable>
        ) : null}
      </View>

      <View style={[s.icon, phase.kind === "verified" && { borderColor: colors.success }]}>
        <Ionicons
          name={phase.kind === "verified" ? "shield-checkmark" : "shield-outline"}
          size={28}
          color={phase.kind === "verified" ? colors.success : colors.bubbleAccent}
        />
      </View>

      {phase.kind === "verified" ? (
        <>
          <Title style={s.center}>Caller ID verified</Title>
          <Body muted style={[s.center, s.gapSm]}>
            Your calls now show {number ?? "your number"} to leads.
          </Body>
          <View style={s.spacer} />
          <Button label={onboarding ? "Start dialing" : "Done"} onPress={finish} fullWidth size="lg" glow />
        </>
      ) : phase.kind === "pending" ? (
        <>
          <Title style={s.center}>Answer and enter this code</Title>
          <Body muted style={[s.center, s.gapSm]}>
            Twilio will call {number} in about 10 seconds. Answer and type this code on your keypad.
          </Body>
          <View style={s.codeBox} accessibilityLabel={`Verification code ${spaced(phase.code)}`}>
            <Text style={s.code} selectable>
              {phase.code}
            </Text>
          </View>
          <View style={s.waiting}>
            <ActivityIndicator color={colors.bubbleAccent} />
            <Text style={s.hint}>Waiting for confirmation · {secondsLeft}s</Text>
          </View>
          <View style={s.spacer} />
          <Button label="Cancel" variant="ghost" onPress={() => setPhase({ kind: "idle" })} fullWidth />
        </>
      ) : (
        <>
          <Title style={s.center}>{onboarding ? "Verify your caller ID" : "Your caller ID"}</Title>
          <Body muted style={[s.center, s.gapSm]}>
            Leads will see your own number when you call. Twilio checks it&apos;s yours with one short call.
          </Body>

          <Text style={s.label}>CALLER ID</Text>
          <View style={s.numberRow}>
            <Ionicons name="call-outline" size={18} color={colors.textMuted} />
            <Text style={s.number}>{number ?? "No phone number"}</Text>
            <View style={[s.badge, phase.kind === "failed" && { borderColor: colors.danger }]}>
              <Text style={[s.badgeText, phase.kind === "failed" && { color: colors.danger }]}>
                {phase.kind === "failed" ? "Failed" : "Not verified"}
              </Text>
            </View>
          </View>
          <Pressable onPress={() => router.push("/phone-number")} hitSlop={8} accessibilityRole="button">
            <Text style={s.link}>Use a different number</Text>
          </Pressable>

          {phase.kind === "failed" ? (
            <View style={s.error}>
              <Ionicons name="alert-circle" size={18} color={colors.danger} />
              <View style={{ flex: 1 }}>
                <Text style={s.errorTitle}>{phase.title}</Text>
                <Text style={s.errorBody}>{phase.message}</Text>
              </View>
            </View>
          ) : null}

          <View style={s.spacer} />
          {phase.kind === "failed" && !phase.canRetry ? null : (
            <Button
              label={phase.kind === "failed" ? "Try again" : "Verify"}
              onPress={() => void verify()}
              loading={phase.kind === "starting"}
              disabled={!callerId.profilePhone}
              fullWidth
              size="lg"
              glow
            />
          )}
          {onboarding ? (
            <Text style={[s.hint, s.center, s.gapSm]}>You can skip this, but calling stays off until it&apos;s done.</Text>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  content: { flexGrow: 1, paddingHorizontal: spacing.xl },
  topBar: { flexDirection: "row", justifyContent: "flex-end", minHeight: 24, marginBottom: spacing.lg },
  topAction: { color: colors.textMuted, fontSize: 15, fontWeight: "600" },
  center: { textAlign: "center" },
  gapSm: { marginTop: spacing.sm },
  spacer: { flex: 1, minHeight: spacing.xl },
  icon: {
    alignSelf: "center",
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.accentRing,
    marginBottom: spacing.lg,
  },
  label: {
    color: colors.sectionLabel,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.8,
    marginTop: spacing.xxl,
    marginBottom: spacing.sm,
  },
  numberRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  number: { flex: 1, color: colors.text, fontSize: 18, fontWeight: "600" },
  badge: {
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: 999,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  badgeText: { color: colors.textMuted, fontSize: 12, fontWeight: "600" },
  link: { color: colors.bubbleAccent, fontSize: 14, fontWeight: "600", marginTop: spacing.sm },
  codeBox: {
    marginTop: spacing.xl,
    paddingVertical: spacing.xl,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.accentRing,
    backgroundColor: colors.surfaceMuted,
    alignItems: "center",
  },
  code: { color: colors.text, fontSize: 52, fontWeight: "800", letterSpacing: 10, fontVariant: ["tabular-nums"] },
  waiting: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.sm, marginTop: spacing.lg },
  hint: { color: colors.textFaint, fontSize: 13 },
  error: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.lg,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.dangerSoft,
  },
  errorTitle: { color: colors.danger, fontSize: 14, fontWeight: "700" },
  errorBody: { color: colors.text, fontSize: 13, marginTop: 2 },
});
