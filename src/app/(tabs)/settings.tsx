import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Switch, View } from "react-native";
import { CallDiagnosticsPanel } from "@/components/CallDiagnosticsPanel";
import { RingbackPicker } from "@/components/RingbackPicker";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Body, Button, Card, Divider, Input, Label, SectionHeader } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { formatPhoneForDisplay } from "@/lib/phone";
import { useQuery } from "@/lib/use-query";
import { describeCallProvider } from "@/lib/calling";
import { switchRingback, type RingbackSound } from "@/lib/calling/ringtone";
import { getApiKey, setApiKey } from "@/services/ocr";
import { getSettings, updateSettings, type AppSettings } from "@/services/settings";
import { listSuppressed, suppressPhone, unsuppressPhone } from "@/services/suppression";
import { colors, radius, spacing, type } from "@/theme";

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
    <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: insets.bottom + spacing.xxl }}>
      {/* Dialing */}
      <Card style={{ padding: spacing.md }}>
        <SectionHeader>Dialing</SectionHeader>

        <Stepper
          label="Maximum attempts"
          hint="A lead is never dialed again beyond this. Answering stops the cycle immediately."
          value={settings.maxAttempts}
          onDecrement={() => bumpNumber("maxAttempts", -1, 1, 5)}
          onIncrement={() => bumpNumber("maxAttempts", 1, 1, 5)}
          warn={settings.maxAttempts > 2 ? "Above the recommended limit of 2." : undefined}
        />

        <Divider style={{ marginVertical: spacing.md }} />

        <Label>Place calls with</Label>
        <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
          {(
            [
              ["app", "This app"],
              ["phone", "Phone dialer"],
            ] as const
          ).map(([choice, label]) => (
            <Pressable
              key={choice}
              onPress={() => set("dialWith", choice)}
              style={[s.chip, settings.dialWith === choice && s.chipActive]}
            >
              <Body
                style={{
                  fontSize: 13,
                  fontWeight: "600",
                  color: settings.dialWith === choice ? colors.onPrimary : colors.textMuted,
                }}
              >
                {label}
              </Body>
            </Pressable>
          ))}
        </View>
        <Body faint style={{ fontSize: 12, marginTop: spacing.sm }}>
          {settings.dialWith === "phone"
            ? "Working a list opens each number in the phone's own dialer. The call leaves the app, so ringing, answering and hanging up cannot be followed — the attempt is still counted, and you record the outcome when you come back."
            : "Calls run inside the app, which is what lets it follow ringing, answering and hanging up, and record the outcome as it happens."}
          {settings.dialWith === "app" && !callProvider.inApp
            ? ` ${callProvider.reason}`
            : ""}
        </Body>

        <Divider style={{ marginVertical: spacing.md }} />

        <Label>Dialing mode</Label>
        <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
          {(["manual", "continuous", "fast"] as const).map((mode) => (
            <Pressable
              key={mode}
              onPress={() => set("dialingMode", mode)}
              style={[s.chip, settings.dialingMode === mode && s.chipActive]}
            >
              <Body
                style={{
                  fontSize: 13,
                  fontWeight: "600",
                  color: settings.dialingMode === mode ? colors.onPrimary : colors.textMuted,
                }}
              >
                {mode[0].toUpperCase() + mode.slice(1)}
              </Body>
            </Pressable>
          ))}
        </View>
        <Body faint style={{ fontSize: 12, marginTop: spacing.sm }}>
          Manual waits for you to tap CALL. Continuous and Fast count down and dial automatically.
        </Body>

        <Divider style={{ marginVertical: spacing.md }} />

        <Stepper
          label="Delay between calls"
          suffix="s"
          value={settings.betweenCallDelay}
          onDecrement={() => bumpNumber("betweenCallDelay", -1, 0, 300)}
          onIncrement={() => bumpNumber("betweenCallDelay", 1, 0, 300)}
        />
        <Stepper
          label="Fast mode delay"
          suffix="s"
          value={settings.fastModeDelay}
          onDecrement={() => bumpNumber("fastModeDelay", -1, 0, 60)}
          onIncrement={() => bumpNumber("fastModeDelay", 1, 0, 60)}
        />

        <Divider style={{ marginVertical: spacing.md }} />

        <Label>While the phone rings</Label>
        <View style={{ flexDirection: "row", marginTop: spacing.sm }}>
          <RingbackPicker value={settings.ringbackSound} onChange={setRingback} />
        </View>
        <Body faint style={{ fontSize: 12, marginTop: spacing.sm }}>
          What you hear waiting for someone to pick up. The rap playlist runs one track into the
          next and starts over at the end. Only you hear it — it is never sent down the call.
          {callProvider.inApp
            ? ""
            : settings.dialWith === "phone"
              ? " Calls are set to go out through the phone's dialer, which plays its own ringing, so nothing chosen here will sound."
              : " This build hands calls to the phone app, which plays its own ringing, so nothing here will sound until in-app calling is available."}
        </Body>

        <Divider style={{ marginVertical: spacing.md }} />

        <Toggle
          label="Shuffle mode"
          hint="Randomize the order of equally-ranked leads within each attempt pass"
          value={settings.shuffleEnabled}
          onChange={(v) => set("shuffleEnabled", v)}
        />
        <Toggle
          label="Explore uncertain leads"
          hint="Now and then, call a group of leads the pickup estimate is still unsure about, in proportion to the chance it is really the better bet, so the ranking keeps learning from your calls. Off ranks strictly on the current estimate."
          value={settings.explorationEnabled}
          onChange={(v) => set("explorationEnabled", v)}
        />
        <Toggle
          label="Haptics"
          hint="Vibrate on call actions"
          value={settings.hapticsEnabled}
          onChange={(v) => set("hapticsEnabled", v)}
        />
        <Toggle
          label="Call diagnostics"
          hint="Show the step-by-step log of a call, with timings. Steps are always recorded, so this can be switched on after a call has already failed."
          value={settings.callDiagnostics}
          onChange={(v) => set("callDiagnostics", v)}
        />
      </Card>

      {/* The last attempt, readable here as well as on the dialer. It is
        * written through to the database step by step, so a call that hung or
        * crashed the app still has its log after a restart. */}
      {settings.callDiagnostics ? <CallDiagnosticsPanel /> : null}

      {/* Phone region */}
      <Card style={{ padding: spacing.md, marginTop: spacing.md }}>
        <SectionHeader>Phone numbers</SectionHeader>
        <Label>Default region</Label>
        <Body faint style={{ fontSize: 12, marginTop: 2 }}>
          Used when an imported number has no country code. Two-letter code, e.g. US, GB, CA.
        </Body>
        <Input
          value={settings.phoneRegion}
          onChangeText={(v) => {
            const value = v.toUpperCase().slice(0, 2);
            if (value.length === 2) set("phoneRegion", value);
          }}
          autoCapitalize="characters"
          maxLength={2}
          style={{ marginTop: spacing.sm, width: 90, ...type.tabular }}
        />
      </Card>

      {/* Calling */}
      <Card style={{ padding: spacing.md, marginTop: spacing.md }}>
        <SectionHeader>Calling</SectionHeader>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: spacing.sm }}>
          <Ionicons name="call" size={16} color={colors.success} />
          <Body muted style={{ fontSize: 13, flex: 1 }}>
            Calls go through your phone&apos;s own dialer — your number, your minutes, no account
            needed. Record the result when you come back and the two-attempt rule takes over.
          </Body>
        </View>
      </Card>

      {/* Image import */}
      <Card style={{ padding: spacing.md, marginTop: spacing.md }}>
        <SectionHeader>Picture import</SectionHeader>
        <Body muted style={{ fontSize: 13 }}>
          {keySaved
            ? "A key is saved on this device. You can photograph a lead sheet and it will be read into an editable preview."
            : "Optional. Add a Claude API key to read leads from photos and screenshots. Spreadsheet import works without one."}
        </Body>

        <Input
          value={apiKey}
          onChangeText={setKeyValue}
          placeholder={keySaved ? "Enter a new key to replace it" : "sk-ant-…"}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          style={{ marginTop: spacing.md }}
        />
        <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
          <Button label="Save key" onPress={() => void saveKey()} disabled={!apiKey.trim()} size="sm" />
          {keySaved ? (
            <Button
              label="Remove"
              variant="ghost"
              size="sm"
              onPress={() => {
                setKeyValue("");
                void setApiKey("").then(() => setKeySaved(false));
              }}
            />
          ) : null}
        </View>
        <Body faint style={{ fontSize: 11, marginTop: spacing.sm }}>
          Stored in this device&apos;s secure keychain — never bundled into the app.
        </Body>
      </Card>

      {/* Suppression */}
      <Card style={{ padding: spacing.md, marginTop: spacing.md }}>
        <SectionHeader>Do Not Call list</SectionHeader>
        <Body muted style={{ fontSize: 13 }}>
          These numbers are never dialed, and stay blocked through future imports.
        </Body>

        <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.md }}>
          <Input
            value={newNumber}
            onChangeText={setNewNumber}
            placeholder="(407) 555-1212"
            keyboardType="phone-pad"
            style={{ flex: 1 }}
          />
          <Button label="Block" icon="ban" variant="secondary" onPress={block} disabled={!newNumber.trim()} />
        </View>

        {suppressed.length === 0 ? (
          <Body faint style={{ fontSize: 12, marginTop: spacing.md }}>
            No suppressed numbers.
          </Body>
        ) : (
          <View style={{ marginTop: spacing.md }}>
            {suppressed.map((entry) => (
              <View key={entry.id} style={s.suppressedRow}>
                <View style={{ flex: 1 }}>
                  <Body style={{ fontSize: 14, ...type.tabular }}>
                    {formatPhoneForDisplay(entry.phoneNumber)}
                  </Body>
                  <Body faint style={{ fontSize: 11 }}>
                    {entry.reason ?? "Blocked"} · {formatDate(entry.createdAt)}
                  </Body>
                </View>
                <Pressable
                  hitSlop={10}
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
                  <Ionicons name="close-circle" size={19} color={colors.textFaint} />
                </Pressable>
              </View>
            ))}
          </View>
        )}
      </Card>

      <Body faint style={{ fontSize: 11, textAlign: "center", marginTop: spacing.xl }}>
        All data lives on this phone. Nothing is uploaded.
      </Body>
    </ScrollView>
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
    <View style={{ marginTop: spacing.sm }}>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Body style={{ flex: 1, fontSize: 14 }}>{label}</Body>
        <View style={s.stepper}>
          <Pressable onPress={onDecrement} hitSlop={8} style={s.stepperButton}>
            <Ionicons name="remove" size={17} color={colors.text} />
          </Pressable>
          <Body style={{ minWidth: 42, textAlign: "center", fontWeight: "700", ...type.tabular }}>
            {value}
            {suffix ?? ""}
          </Body>
          <Pressable onPress={onIncrement} hitSlop={8} style={s.stepperButton}>
            <Ionicons name="add" size={17} color={colors.text} />
          </Pressable>
        </View>
      </View>
      {hint ? (
        <Body faint style={{ fontSize: 11, marginTop: 2 }}>
          {hint}
        </Body>
      ) : null}
      {warn ? (
        <Body style={{ fontSize: 11, marginTop: 2, color: colors.warning }}>{warn}</Body>
      ) : null}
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
    <View style={{ flexDirection: "row", alignItems: "center", marginTop: spacing.sm }}>
      <View style={{ flex: 1 }}>
        <Body style={{ fontSize: 14 }}>{label}</Body>
        {hint ? (
          <Body faint style={{ fontSize: 11 }}>
            {hint}
          </Body>
        ) : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ true: colors.primary, false: colors.surfaceRaised }}
        thumbColor={colors.text}
      />
    </View>
  );
}

const s = StyleSheet.create({
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
  chipActive: { backgroundColor: colors.primary, borderColor: "transparent" },
  stepper: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: colors.surfaceMuted,
    borderRadius: radius.md,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
  },
  stepperButton: { padding: 4 },
  suppressedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
});
