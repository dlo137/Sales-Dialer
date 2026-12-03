import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { CallDiagnosticsPanel } from "@/components/CallDiagnosticsPanel";
import { RingbackPicker } from "@/components/RingbackPicker";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Pill } from "@/components/Pill";
import { GlowCard, Input } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { formatPhoneForDisplay } from "@/lib/phone";
import { useQuery } from "@/lib/use-query";
import { describeCallProvider } from "@/lib/calling";
import { switchRingback, type RingbackSound } from "@/lib/calling/ringtone";
import { getApiKey, setApiKey } from "@/services/ocr";
import { getSettings, updateSettings, type AppSettings } from "@/services/settings";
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

  const [apiKey, setKeyValue] = useState("");
  const [keySaved, setKeySaved] = useState(false);
  const [newNumber, setNewNumber] = useState("");

  useEffect(() => {
    void getApiKey().then((key) => setKeySaved(Boolean(key)));
  }, []);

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

  async function saveKey() {
    await setApiKey(apiKey);
    setKeySaved(Boolean(apiKey.trim()));
    setKeyValue("");
    Alert.alert(
      apiKey.trim() ? "Key saved" : "Key removed",
      apiKey.trim()
        ? "Stored in this device's keychain. Picture import is now available."
        : "Picture import is now disabled. Spreadsheet import still works.",
    );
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
      <Section title="DIALING">
        <Stepper
          label="Maximum attempts"
          hint="A lead is never dialed again beyond this. Answering stops the cycle immediately."
          value={settings.maxAttempts}
          onDecrement={() => bumpNumber("maxAttempts", -1, 1, 5)}
          onIncrement={() => bumpNumber("maxAttempts", 1, 1, 5)}
          warn={settings.maxAttempts > 2 ? "Above the recommended limit of 2." : undefined}
        />

        <Rule />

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
            ["continuous", "Continuous"],
            ["fast", "Fast"],
          ]}
          onChange={(mode) => set("dialingMode", mode)}
        />
        <Text style={s.hint}>
          Manual waits for you to tap Call. Continuous and Fast count down and dial automatically.
        </Text>

        <Rule />

        <Stepper
          label="Delay between calls"
          suffix="s"
          value={settings.betweenCallDelay}
          onDecrement={() => bumpNumber("betweenCallDelay", -1, 0, 300)}
          onIncrement={() => bumpNumber("betweenCallDelay", 1, 0, 300)}
        />
        <View style={{ height: spacing.md }} />
        <Stepper
          label="Fast mode delay"
          suffix="s"
          value={settings.fastModeDelay}
          onDecrement={() => bumpNumber("fastModeDelay", -1, 0, 60)}
          onIncrement={() => bumpNumber("fastModeDelay", 1, 0, 60)}
        />

        <Rule />

        <Text style={s.rowLabel}>While the phone rings</Text>
        <View style={{ flexDirection: "row", marginTop: spacing.sm }}>
          <RingbackPicker value={settings.ringbackSound} onChange={setRingback} style={s.picker} />
        </View>
        <Text style={s.hint}>
          What you hear waiting for someone to pick up. The rap playlist runs one track into the
          next and starts over at the end. Only you hear it — it is never sent down the call.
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
        <Rule />
        <Toggle
          label="Call diagnostics"
          hint="Show the step-by-step log of a call, with timings. Steps are always recorded, so this can be switched on after a call has already failed."
          value={settings.callDiagnostics}
          onChange={(v) => set("callDiagnostics", v)}
        />
      </Section>

      {/* The last attempt, readable here as well as on the dialer. It is
        * written through to the database step by step, so a call that hung or
        * crashed the app still has its log after a restart. */}
      {settings.callDiagnostics ? (
        <View style={{ marginTop: spacing.md }}>
          <CallDiagnosticsPanel />
        </View>
      ) : null}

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

      <Section title="CALLING">
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: spacing.sm }}>
          <Ionicons name="call-outline" size={18} color={colors.bubbleAccent} style={{ marginTop: 1 }} />
          <Text style={[s.body, { flex: 1 }]}>
            Calls go through your phone&apos;s own dialer — your number, your minutes, no account
            needed. Record the result when you come back and the two-attempt rule takes over.
          </Text>
        </View>
      </Section>

      <Section title="PICTURE IMPORT">
        <Text style={s.body}>
          {keySaved
            ? "A key is saved on this device. You can photograph a lead sheet and it will be read into an editable preview."
            : "Optional. Add a Claude API key to read leads from photos and screenshots. Spreadsheet import works without one."}
        </Text>

        <Input
          value={apiKey}
          onChangeText={setKeyValue}
          placeholder={keySaved ? "Enter a new key to replace it" : "sk-ant-…"}
          placeholderTextColor={colors.textFaint}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          style={[s.input, { marginTop: spacing.md }]}
        />
        <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.md }}>
          <Pill label="Save key" icon="key-outline" tone="accent" onPress={() => void saveKey()} disabled={!apiKey.trim()} />
          {keySaved ? (
            <Pill
              label="Remove"
              tone="danger"
              onPress={() => {
                setKeyValue("");
                void setApiKey("").then(() => setKeySaved(false));
              }}
            />
          ) : null}
        </View>
        <Text style={[s.hint, { fontSize: 11 }]}>
          Stored in this device&apos;s secure keychain — never bundled into the app.
        </Text>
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

      <View style={s.footer}>
        <Ionicons name="lock-closed-outline" size={13} color={colors.hudMuted} />
        <Text style={s.footerText}>All data lives on this phone. Nothing is uploaded.</Text>
      </View>
    </ScrollView>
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
}: {
  label: string;
  value: number;
  suffix?: string;
  hint?: string;
  warn?: string;
  onIncrement: () => void;
  onDecrement: () => void;
}) {
  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
        <Text style={[s.rowLabel, { flex: 1, marginTop: 0 }]}>{label}</Text>
        <Pressable
          onPress={onDecrement}
          hitSlop={8}
          style={({ pressed }) => [s.stepButton, pressed && { opacity: 0.6 }]}
          accessibilityRole="button"
          accessibilityLabel={`Decrease ${label.toLowerCase()}`}
        >
          <Ionicons name="remove" size={18} color={colors.bubbleAccent} />
        </Pressable>
        <Text style={s.stepValue} accessibilityLiveRegion="polite">
          {value}
          {suffix ?? ""}
        </Text>
        <Pressable
          onPress={onIncrement}
          hitSlop={8}
          style={({ pressed }) => [s.stepButton, pressed && { opacity: 0.6 }]}
          accessibilityRole="button"
          accessibilityLabel={`Increase ${label.toLowerCase()}`}
        >
          <Ionicons name="add" size={18} color={colors.bubbleAccent} />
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

const s = StyleSheet.create({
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
