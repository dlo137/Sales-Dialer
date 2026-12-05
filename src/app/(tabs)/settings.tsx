import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
// import { CallDiagnosticsPanel } from "@/components/CallDiagnosticsPanel";
import { RingbackPicker } from "@/components/RingbackPicker";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Pill } from "@/components/Pill";
import { PlanChangeModal, type PlanChange } from "@/components/PlanChangeModal";
import { FadeIn } from "@/components/FadeIn";
import { GlowCard, Input } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { formatPhoneForDisplay } from "@/lib/phone";
import { useAccount } from "@/lib/useAccount";
import { usePlanSync } from "@/lib/usePlanSync";
import { syncPlanWithServer, type PlanSyncStatus } from "@/services/plan";
import { useCallerId } from "@/lib/callerId/useCallerId";
import type { CallerIdStatus } from "@/lib/callerId/state";
import { deleteAccount, syncCallerIdInBackground } from "@/services/callerId";
import { resetWelcome } from "@/services/account";
import { useQuery } from "@/lib/use-query";
import { describeCallProvider } from "@/lib/calling";
import { switchRingback, type RingbackSound } from "@/lib/calling/ringtone";
import {
  FREE_LIMITS,
  refreshEntitlement,
  resetFreeCallCounter,
  type DevPlan,
} from "@/lib/entitlements/freeTier";
import {
  canManageSubscription,
  showPaywall,
  useFreeTier,
} from "@/lib/entitlements/useFreeTier";
import {
  getSettings,
  RING_DURATION_MAX,
  RING_DURATION_MIN,
  updateSettings,
  type AppSettings,
} from "@/services/settings";
import { listSuppressed, suppressPhone, unsuppressPhone } from "@/services/suppression";
import { colors, spacing, type } from "@/theme";

export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const { data, refresh } = useQuery(() => ({
    settings: getSettings(),
    suppressed: listSuppressed(),
    // Re-read with the settings rather than memoized: which provider carries a
    // call now depends on a setting on this very screen.
    callProvider: describeCallProvider(),
  }));

  const { settings, suppressed, callProvider } = data;

  const [newNumber, setNewNumber] = useState("");
  const plan = useFreeTier();
  const planSync = usePlanSync();
  const [planChange, setPlanChange] = useState<PlanChange | null>(null);
  const [deleting, setDeleting] = useState(false);

  function confirmDeleteAccount() {
    Alert.alert(
      "Delete your account?",
      "Your phone number and caller ID are removed from our server and from Twilio. Your leads and call history stay on this phone. You'll be asked for your number again.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            setDeleting(true);
            void deleteAccount().then((result) => {
              setDeleting(false);
              if (!result.ok) {
                Alert.alert("Couldn't delete your account", result.message);
                return;
              }
              void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              // Home asks for a number, as on first launch.
              router.navigate("/");
            });
          },
        },
      ],
    );
  }
  const account = useAccount();
  const callerId = useCallerId();

  // The server saved the plan: a success tap to go with the "Saved" line.
  useEffect(() => {
    if (planSync === "saved") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  }, [planSync]);

  // Check the server each time Settings comes into view: the plan with the
  // store, the number and caller ID with Supabase. Each answer lands in a
  // cache this screen listens to, so the rows update as soon as it's back.
  useFocusEffect(
    useCallback(() => {
      void refreshEntitlement();
      void syncPlanWithServer();
      void syncCallerIdInBackground();
    }, []),
  );

  function set<K extends keyof AppSettings>(key: K, value: AppSettings[K]) {
    updateSettings({ [key]: value } as Partial<AppSettings>);
    refresh();
  }

  /**
   * Change the waiting sound.
   *
   * Saved like any other setting, and handed to the ringback as well: if a
   * call happens to be ringing while this is changed, that call's sound swaps
   * over rather than the change waiting for the call after it.
   */
  function setRingback(sound: RingbackSound) {
    set("ringbackSound", sound);
    void switchRingback(sound);
  }

  function bumpNumber(key: keyof AppSettings, delta: number, min: number, max: number) {
    const current = Number(settings[key]);
    const next = Math.min(max, Math.max(min, current + delta));
    set(key, next as AppSettings[typeof key]);
  }

  function block() {
    const result = suppressPhone(newNumber, "Added manually");
    if (!result.ok) {
      Alert.alert("Not a valid number", result.message);
      return;
    }
    setNewNumber("");
    refresh();
  }

  return (
    <ScrollView
      contentContainerStyle={{ padding: spacing.lg, paddingBottom: insets.bottom + spacing.xxl }}
      keyboardShouldPersistTaps="handled"
    >
      <Section title="PLAN">
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
          {/* Keyed on the plan, so a change plays the fade-in again. */}
          <FadeIn key={plan.pro ? "pro" : "free"} style={{ flex: 1 }}>
            <Text style={[s.rowLabel, plan.pro && { color: colors.gold }]}>{plan.pro ? "Pro" : "Free plan"}</Text>
            <Text style={[s.hint, { marginTop: 2 }]}>
              {plan.pro
                ? "Unlimited calls and lead lists."
                : `${plan.callsRemaining} of ${plan.maxCalls} free calls left · ${plan.maxLists} lead list`}
            </Text>
            <PlanSyncLine status={planSync} />
          </FadeIn>
          {plan.pro ? (
            canManageSubscription() ? (
              <Pill
                label="Downgrade"
                icon="arrow-down-circle-outline"
                onPress={() => setPlanChange({ kind: "downgrade" })}
              />
            ) : null
          ) : (
            <Pill
              label="Upgrade"
              icon="arrow-up-circle"
              tone="gold"
              onPress={() => setPlanChange({ kind: "upgrade" })}
            />
          )}
        </View>
        <View style={s.phoneRow}>
          <Ionicons name="call-outline" size={18} color={account.phone ? colors.bubbleAccent : colors.textFaint} />
          <View style={{ flex: 1 }}>
            <Text style={s.rowLabel}>{account.phone ? formatPhoneForDisplay(account.phone) : "No phone number"}</Text>
            <Text style={[s.hint, { marginTop: 2 }]}>
              {account.phone ? "Registered number" : "Register the number you dial from"}
            </Text>
          </View>
          <Pill
            label={account.phone ? "Change" : "Add"}
            icon={account.phone ? "create-outline" : "add"}
            tone="accent"
            onPress={() => router.push("/phone-number")}
          />
        </View>
        {account.phone ? (
          <View style={s.phoneRow}>
            <Ionicons
              name={callerId.status === "verified" ? "shield-checkmark" : "shield-outline"}
              size={18}
              color={callerId.status === "verified" ? colors.success : colors.warning}
            />
            <View style={{ flex: 1 }}>
              <Text style={s.rowLabel}>
                Caller ID{" "}
                <Text style={{ color: CALLER_ID_LABELS[callerId.status].color }}>
                  {CALLER_ID_LABELS[callerId.status].text}
                </Text>
              </Text>
              <Text style={[s.hint, { marginTop: 2 }]}>
                {callerId.status === "verified"
                  ? `Leads see ${formatPhoneForDisplay(account.phone)}`
                  : callerId.ready
                    ? "Calls show the dialer's shared number until you verify"
                    : "Verify your number before calling"}
              </Text>
            </View>
            <Pill
              label={callerId.status === "verified" ? "Re-verify" : "Verify"}
              icon="shield-checkmark-outline"
              tone={callerId.status === "verified" ? "neutral" : "accent"}
              onPress={() => router.push("/caller-id")}
            />
          </View>
        ) : null}
        {__DEV__ ? <DevPlanControls onChoose={(to) => setPlanChange({ kind: "dev", to })} /> : null}
        <PlanChangeModal change={planChange} onClose={() => setPlanChange(null)} />
      </Section>

      <Section title="DIALING">
        <Text style={s.rowLabel}>Place calls with</Text>
        <Segmented
          value={settings.dialWith}
          options={[
            ["app", "This app"],
            ["phone", "Phone dialer"],
          ]}
          onChange={(choice) => set("dialWith", choice)}
        />
        <Text style={s.hint}>
          {settings.dialWith === "phone"
            ? "Working a list opens each number in the phone's own dialer. The call leaves the app, so ringing, answering and hanging up cannot be followed — the attempt is still counted, and you record the outcome when you come back."
            : "Calls run inside the app, which is what lets it follow ringing, answering and hanging up, and record the outcome as it happens."}
          {settings.dialWith === "app" && !callProvider.inApp ? ` ${callProvider.reason}` : ""}
        </Text>

        <Rule />

        <Text style={s.rowLabel}>Dialing mode</Text>
        <Segmented
          value={settings.dialingMode}
          options={[
            ["manual", "Manual"],
            ["fast", "Fast"],
          ]}
          onChange={(mode) => set("dialingMode", mode)}
        />
        <Text style={s.hint}>
          Manual waits for you to tap Call. Fast counts down and dials automatically.
        </Text>

        <Rule />

        <Stepper
          label="Maximum attempts"
          hint="A lead is never dialed again beyond this. Answering stops the cycle immediately."
          value={settings.maxAttempts}
          onDecrement={() => bumpNumber("maxAttempts", -1, 1, 5)}
          onIncrement={() => bumpNumber("maxAttempts", 1, 1, 5)}
          incrementLocked={!plan.pro && settings.maxAttempts + 1 > FREE_LIMITS.maxAttemptsPerLead}
          warn={settings.maxAttempts > FREE_LIMITS.maxAttemptsPerLead ? "Above Free Plan Limit" : undefined}
        />

        <Rule />

        <Stepper
          label="Delay between calls"
          suffix="s"
          value={settings.betweenCallDelay}
          onDecrement={() => bumpNumber("betweenCallDelay", -1, 0, 300)}
          onIncrement={() => bumpNumber("betweenCallDelay", 1, 0, 300)}
          decrementLocked={!plan.pro && settings.betweenCallDelay - 1 < FREE_LIMITS.minCallDelay}
          incrementLocked={!plan.pro && settings.betweenCallDelay + 1 > FREE_LIMITS.maxCallDelay}
        />

        <Rule />

        <Stepper
          label="Ring duration"
          suffix="s"
          hint="How long a call rings before it is hung up and counted as no answer."
          value={settings.ringDuration}
          onDecrement={() => bumpNumber("ringDuration", -1, RING_DURATION_MIN, RING_DURATION_MAX)}
          onIncrement={() => bumpNumber("ringDuration", 1, RING_DURATION_MIN, RING_DURATION_MAX)}
          incrementLocked={!plan.pro && settings.ringDuration + 1 > FREE_LIMITS.maxRingDuration}
        />

        <Rule />

        <Toggle
          label="Speaker on by default"
          hint="Start every call on the loudspeaker instead of the earpiece. The Speaker button on the dialer still switches it during a call. In-app calls only."
          value={settings.speakerByDefault}
          onChange={(v) => set("speakerByDefault", v)}
        />

        <Rule />

        <Text style={s.rowLabel}>While the phone rings</Text>
        <View style={{ flexDirection: "row", marginTop: spacing.sm }}>
          <RingbackPicker value={settings.ringbackSound} onChange={setRingback} style={s.picker} />
        </View>
        <Text style={s.hint}>
          What you hear waiting for someone to pick up. Only you hear it — it is never sent down the call.
          {callProvider.inApp
            ? ""
            : settings.dialWith === "phone"
              ? " Calls are set to go out through the phone's dialer, which plays its own ringing, so nothing chosen here will sound."
              : " This build hands calls to the phone app, which plays its own ringing, so nothing here will sound until in-app calling is available."}
        </Text>
      </Section>


      <Section title="BEHAVIOR">
        <Toggle
          label="Shuffle mode"
          hint="Randomize the order of equally-ranked leads within each attempt pass."
          value={settings.shuffleEnabled}
          onChange={(v) => set("shuffleEnabled", v)}
        />
        <Rule />
        <Toggle
          label="Explore uncertain leads"
          hint="Now and then, call a group of leads the pickup estimate is still unsure about, so the ranking keeps learning from your calls. Off ranks strictly on the current estimate."
          value={settings.explorationEnabled}
          onChange={(v) => set("explorationEnabled", v)}
        />
        <Rule />
        <Toggle
          label="Haptics"
          hint="Vibrate on call actions."
          value={settings.hapticsEnabled}
          onChange={(v) => set("hapticsEnabled", v)}
        />
        {/* Call diagnostics: commented out for now. Uncomment this toggle,
          * the panel below and the CallDiagnosticsPanel import to restore it.
        <Rule />
        <Toggle
          label="Call diagnostics"
          hint="Show the step-by-step log of a call, with timings. Steps are always recorded, so this can be switched on after a call has already failed."
          value={settings.callDiagnostics}
          onChange={(v) => set("callDiagnostics", v)}
        />
        */}
      </Section>

      {/* The last attempt, readable here as well as on the dialer. It is
        * written through to the database step by step, so a call that hung or
        * crashed the app still has its log after a restart.
      {settings.callDiagnostics ? (
        <View style={{ marginTop: spacing.md }}>
          <CallDiagnosticsPanel />
        </View>
      ) : null}
      */}

      <Section title="PHONE NUMBERS">
        <Text style={s.rowLabel}>Default region</Text>
        <Text style={[s.hint, { marginTop: 2 }]}>
          Used when an imported number has no country code. Two-letter code, e.g. US, GB, CA.
        </Text>
        <Input
          value={settings.phoneRegion}
          onChangeText={(v) => {
            const value = v.toUpperCase().slice(0, 2);
            if (value.length === 2) set("phoneRegion", value);
          }}
          autoCapitalize="characters"
          maxLength={2}
          style={[s.input, { marginTop: spacing.md, width: 90, textAlign: "center", ...type.tabular }]}
        />
      </Section>

      <Section title="DO NOT CALL LIST">
        <Text style={s.body}>These numbers are never dialed, and stay blocked through future imports.</Text>

        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.md }}>
          <Input
            value={newNumber}
            onChangeText={setNewNumber}
            placeholder="(407) 555-1212"
            placeholderTextColor={colors.textFaint}
            keyboardType="phone-pad"
            style={[s.input, { flex: 1 }]}
          />
          <Pill
            label="Block"
            icon="ban"
            tone="danger"
            onPress={block}
            disabled={!newNumber.trim()}
            style={{ height: 44, borderRadius: 22 }}
          />
        </View>

        {suppressed.length === 0 ? (
          <Text style={[s.hint, { marginTop: spacing.md }]}>No blocked numbers yet.</Text>
        ) : (
          <View style={{ marginTop: spacing.md }}>
            {suppressed.map((entry) => (
              <View key={entry.id} style={s.suppressedRow}>
                <View style={{ flex: 1 }}>
                  <Text style={s.suppressedNumber}>{formatPhoneForDisplay(entry.phoneNumber)}</Text>
                  <Text style={[s.hint, { marginTop: 2, fontSize: 11 }]}>
                    {entry.reason ?? "Blocked"} · {formatDate(entry.createdAt)}
                  </Text>
                </View>
                <Pressable
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel={`Unblock ${formatPhoneForDisplay(entry.phoneNumber)}`}
                  onPress={() =>
                    Alert.alert(
                      "Unblock this number?",
                      "Leads already marked Do Not Call stay marked — unblocking does not put them back in the queue.",
                      [
                        { text: "Cancel", style: "cancel" },
                        {
                          text: "Unblock",
                          onPress: () => {
                            unsuppressPhone(entry.id);
                            refresh();
                          },
                        },
                      ],
                    )
                  }
                >
                  <Ionicons name="close-circle" size={20} color={colors.hudMuted} />
                </Pressable>
              </View>
            ))}
          </View>
        )}
      </Section>

      <Section title="ACCOUNT">
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
          <View style={{ flex: 1 }}>
            <Text style={s.rowLabel}>Delete account</Text>
            <Text style={[s.hint, { marginTop: 2 }]}>
              Removes your number and caller ID from our server. Leads on this phone stay.
            </Text>
          </View>
          <Pill
            label={deleting ? "Deleting…" : "Delete"}
            icon="trash-outline"
            tone="danger"
            onPress={confirmDeleteAccount}
            disabled={deleting}
          />
        </View>
      </Section>

      <View style={s.footer}>
        <Ionicons name="lock-closed-outline" size={13} color={colors.hudMuted} />
        <Text style={s.footerText}>
          Leads and calls live on this phone. Only your number and caller ID are kept on our server.
        </Text>
      </View>
    </ScrollView>
  );
}

/**
 * Development builds only: pretend to be free or Pro, and start the free calls
 * over. `__DEV__` is false in a production build, so none of this ships.
 */
function DevPlanControls({ onChoose }: { onChoose: (plan: DevPlan) => void }) {
  const { devPlan: current } = useFreeTier();
  const choices: { label: string; value: DevPlan }[] = [
    { label: "Real", value: null },
    { label: "Free", value: "free" },
    { label: "Pro", value: "pro" },
  ];
  return (
    <View style={{ marginTop: spacing.md }}>
      <Text style={s.hint}>DEV · plan override</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.sm }}>
        {choices.map((choice) => (
          <Pill
            key={choice.label}
            label={choice.label}
            tone={current === choice.value ? "accent" : "neutral"}
            onPress={() => {
              void Haptics.selectionAsync();
              // Already in effect: nothing to ask.
              if (current !== choice.value) onChoose(choice.value);
            }}
          />
        ))}
        <Pill
          label="Reset free calls"
          icon="refresh"
          onPress={() => {
            void Haptics.selectionAsync();
            resetFreeCallCounter();
          }}
        />
        <Pill
          label="Ask for number again"
          icon="person-add-outline"
          onPress={() => {
            // Home first: the sheet presents once that tab is in front.
            router.navigate("/");
            resetWelcome();
          }}
        />
      </View>
    </View>
  );
}

/** Under the plan: the server profile being updated, then the outcome. */
function PlanSyncLine({ status }: { status: PlanSyncStatus }) {
  if (status === "idle") return null;
  const look = {
    saving: { color: colors.textMuted, text: "Saving to your account…" },
    saved: { color: colors.success, text: "Saved to your account" },
    failed: { color: colors.warning, text: "Couldn't save to your account. It'll try again." },
  }[status];
  return (
    <FadeIn key={status} style={s.syncLine}>
      {status === "saving" ? (
        <ActivityIndicator size="small" color={look.color} />
      ) : (
        <Ionicons name={status === "saved" ? "checkmark-circle" : "alert-circle"} size={14} color={look.color} />
      )}
      <Text style={[s.hint, { color: look.color }]}>{look.text}</Text>
    </FadeIn>
  );
}

/** A caps label over a glowing card, the way Follow-Ups groups its list. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={s.section}>
      <Text style={s.sectionLabel} accessibilityRole="header">
        {title}
      </Text>
      <GlowCard contentStyle={s.card}>{children}</GlowCard>
    </View>
  );
}

function Rule() {
  return <View style={s.rule} />;
}

/** One choice out of a few, as equal-width pills; the chosen one lit cyan. */
function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <View style={s.segmented} accessibilityRole="radiogroup">
      {options.map(([choice, label]) => {
        const active = value === choice;
        return (
          <Pressable
            key={choice}
            onPress={() => onChange(choice)}
            style={[s.segment, active && s.segmentActive]}
            accessibilityRole="radio"
            accessibilityState={{ checked: active }}
          >
            <Text style={[s.segmentText, active && { color: colors.bubbleAccent }]} numberOfLines={1}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Stepper({
  label,
  value,
  suffix,
  hint,
  warn,
  onIncrement,
  onDecrement,
  incrementLocked,
  decrementLocked,
}: {
  label: string;
  value: number;
  suffix?: string;
  hint?: string;
  warn?: string;
  onIncrement: () => void;
  onDecrement: () => void;
  /** The next step up is a Pro value: greyed, and tapping opens the paywall. */
  incrementLocked?: boolean;
  decrementLocked?: boolean;
}) {
  const lockedColor = colors.textFaint;
  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
        <Text style={[s.rowLabel, { flex: 1, marginTop: 0 }]}>{label}</Text>
        <Pressable
          onPress={decrementLocked ? () => showPaywall("pro_setting") : onDecrement}
          hitSlop={8}
          style={({ pressed }) => [s.stepButton, decrementLocked && s.stepLocked, pressed && { opacity: 0.6 }]}
          accessibilityRole="button"
          accessibilityLabel={`Decrease ${label.toLowerCase()}${decrementLocked ? ", Pro only" : ""}`}
        >
          <Ionicons name="remove" size={18} color={decrementLocked ? lockedColor : colors.bubbleAccent} />
        </Pressable>
        <Text style={s.stepValue} accessibilityLiveRegion="polite">
          {value}
          {suffix ?? ""}
        </Text>
        <Pressable
          onPress={incrementLocked ? () => showPaywall("pro_setting") : onIncrement}
          hitSlop={8}
          style={({ pressed }) => [s.stepButton, incrementLocked && s.stepLocked, pressed && { opacity: 0.6 }]}
          accessibilityRole="button"
          accessibilityLabel={`Increase ${label.toLowerCase()}${incrementLocked ? ", Pro only" : ""}`}
        >
          <Ionicons name="add" size={18} color={incrementLocked ? lockedColor : colors.bubbleAccent} />
        </Pressable>
      </View>
      {hint ? <Text style={s.hint}>{hint}</Text> : null}
      {warn ? <Text style={[s.hint, { color: colors.warning }]}>{warn}</Text> : null}
    </View>
  );
}

function Toggle({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
      <View style={{ flex: 1 }}>
        <Text style={[s.rowLabel, { marginTop: 0 }]}>{label}</Text>
        {hint ? <Text style={[s.hint, { marginTop: 2 }]}>{hint}</Text> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ true: colors.bubbleAccent, false: colors.hudAvatar }}
        ios_backgroundColor={colors.hudAvatar}
        thumbColor={colors.text}
        accessibilityLabel={label}
      />
    </View>
  );
}

const CALLER_ID_LABELS: Record<CallerIdStatus, { text: string; color: string }> = {
  verified: { text: "✓ Verified", color: colors.success },
  pending: { text: "· Verifying", color: colors.warning },
  failed: { text: "· Failed", color: colors.danger },
  none: { text: "· Not verified", color: colors.warning },
};

const s = StyleSheet.create({
  syncLine: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
  phoneRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  section: { marginTop: spacing.xl },
  sectionLabel: {
    color: colors.sectionLabel,
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 2.5,
    marginBottom: spacing.sm,
    marginLeft: 4,
  },
  card: { padding: 18 },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: colors.hudBorder, marginVertical: spacing.lg },

  rowLabel: { color: colors.text, fontSize: 15, fontWeight: "600" },
  body: { color: colors.hudMuted, fontSize: 14, lineHeight: 20 },
  hint: { color: colors.hudMuted, fontSize: 12, lineHeight: 17, marginTop: spacing.sm },

  segmented: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm },
  segment: {
    flex: 1,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
    borderRadius: 19,
    borderWidth: 1,
    borderColor: colors.hudBorder,
  },
  segmentActive: { borderColor: colors.accentRing, backgroundColor: colors.keyGhostFill },
  segmentText: { color: colors.hudMuted, fontSize: 14, fontWeight: "600" },

  stepButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: colors.accentRing,
    alignItems: "center",
    justifyContent: "center",
  },
  stepLocked: { borderColor: colors.border, backgroundColor: colors.surfaceMuted },
  stepValue: { color: colors.text, fontSize: 18, fontWeight: "800", minWidth: 40, textAlign: "center", ...type.tabular },

  picker: { borderRadius: 19, borderColor: colors.hudLightBorder, backgroundColor: "transparent" },
  input: { backgroundColor: colors.hudBackground, borderColor: colors.hudBorder, borderRadius: 14 },

  suppressedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hudBorder,
  },
  suppressedNumber: { color: colors.text, fontSize: 15, fontWeight: "600", ...type.tabular },

  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: spacing.xxl,
  },
  footerText: { color: colors.hudMuted, fontSize: 12 },
});
