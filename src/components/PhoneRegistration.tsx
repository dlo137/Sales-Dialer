import { Ionicons } from "@expo/vector-icons";
import { getCountryCallingCode } from "libphonenumber-js";
import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Body, Button, Title } from "@/components/ui";
import { formatAsYouType, formatPhoneForDisplay, getDefaultPhoneRegion, parsePhone, phoneSearchKey } from "@/lib/phone";
import { colors, radius, spacing } from "@/theme";

/**
 * Ask for the user's phone number: on first launch (as a sheet over the home
 * screen), and from Settings to add or change it (as a full screen). The
 * number is formatted as it's typed, and Continue waits for one that parses.
 */
export function PhoneRegistration({
  initial,
  title,
  subtitle,
  submitLabel,
  onSubmit,
  onSkip,
  skipLabel = "Skip for now",
  sheet = false,
}: {
  /** A number already saved, in E.164, to start from. */
  initial?: string | null;
  title: string;
  subtitle: string;
  submitLabel: string;
  onSubmit: (e164: string) => void;
  onSkip?: () => void;
  skipLabel?: string;
  /** Lay out for a bottom sheet: sized to its content, no safe-area top padding. */
  sheet?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const region = getDefaultPhoneRegion();
  const prefix = `+${getCountryCallingCode(region)}`;

  const [value, setValue] = useState(() => (initial ? formatPhoneForDisplay(initial) : ""));
  const [focused, setFocused] = useState(false);
  const [touched, setTouched] = useState(false);

  const parsed = parsePhone(value, region);
  const digits = phoneSearchKey(value).length;
  // Only complain once the user has typed a full number or moved on.
  const showError = !parsed.valid && digits > 0 && (touched || digits >= 10);
  const borderColor = showError ? colors.danger : focused ? colors.bubbleAccent : colors.border;

  function submit() {
    if (parsed.valid && parsed.e164) onSubmit(parsed.e164);
    else setTouched(true);
  }

  const form = (
    <>
        <View style={s.icon}>
          <Ionicons name="call" size={28} color={colors.bubbleAccent} />
        </View>
        <Title style={s.center}>{title}</Title>
        <Body muted style={[s.center, { marginTop: spacing.sm }]}>
          {subtitle}
        </Body>

        <Text style={s.label}>MOBILE NUMBER</Text>
        <View style={[s.field, { borderColor }]}>
          <View style={s.prefix}>
            <Text style={s.prefixText}>{prefix}</Text>
          </View>
          <TextInput
            value={value}
            onChangeText={(text) => setValue(formatAsYouType(text, region))}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              setTouched(true);
            }}
            onSubmitEditing={submit}
            placeholder="(555) 123-4567"
            placeholderTextColor={colors.textFaint}
            keyboardType="phone-pad"
            textContentType="telephoneNumber"
            autoComplete="tel"
            returnKeyType="done"
            // Not in the sheet: the keyboard rising mid-slide makes the sheet lurch.
            autoFocus={!initial && !sheet}
            style={s.input}
            accessibilityLabel="Your phone number"
          />
          {parsed.valid ? <Ionicons name="checkmark-circle" size={20} color={colors.success} /> : null}
        </View>
        <Text style={[s.hint, showError && { color: colors.danger }]}>
          {showError ? "That doesn't look like a complete number." : "You can change this anytime in Settings."}
        </Text>

        {sheet ? <View style={{ height: spacing.xl }} /> : <View style={{ flex: 1 }} />}

        <Button label={submitLabel} onPress={submit} disabled={!parsed.valid} fullWidth size="lg" glow />
        {onSkip ? (
          <Button label={skipLabel} variant="ghost" onPress={onSkip} fullWidth style={{ marginTop: spacing.sm }} />
        ) : null}
    </>
  );

  if (sheet) {
    return <View style={{ paddingTop: spacing.xl, paddingBottom: insets.bottom + spacing.lg }}>{form}</View>;
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        contentContainerStyle={[s.content, { paddingTop: insets.top + spacing.xxl, paddingBottom: insets.bottom + spacing.xl }]}
        keyboardShouldPersistTaps="handled"
      >
        {form}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  content: { flexGrow: 1, paddingHorizontal: spacing.xl },
  center: { textAlign: "center" },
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
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingRight: spacing.md,
  },
  prefix: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRightWidth: 1,
    borderRightColor: colors.border,
  },
  prefixText: { color: colors.textMuted, fontSize: 18, fontWeight: "600" },
  input: { flex: 1, color: colors.text, fontSize: 20, fontWeight: "600", paddingVertical: spacing.md, letterSpacing: 0.5 },
  hint: { color: colors.textFaint, fontSize: 13, marginTop: spacing.sm },
});
