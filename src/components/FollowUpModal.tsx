import DateTimePicker, { type DateTimePickerEvent } from "@react-native-community/datetimepicker";
import { useEffect, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Body, Button, Label, Title } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import { colors, radius, spacing } from "@/theme";

/**
 * Picking when a lead comes back.
 *
 * The presets cover the overwhelming majority of follow-ups in one tap, so they
 * stay front and centre; the picker underneath is for the call where the lead
 * named an actual time. iOS gets an inline spinner, Android opens its own
 * dialogs and cannot do date and time together, so it gets one button each.
 */

export type FollowUpModalProps = {
  visible: boolean;
  /** Seeds the picker when the sheet opens. Defaults to tomorrow at 10am. */
  initial?: number | null;
  onCancel: () => void;
  /** Receives the chosen moment as a Unix timestamp in seconds. */
  onConfirm: (whenSeconds: number) => void;
};

function tomorrowAt10(): Date {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(10, 0, 0, 0);
  return d;
}

function addHours(hours: number): Date {
  return new Date(Date.now() + hours * 3600 * 1000);
}

function nextWeekAt10(): Date {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  d.setHours(10, 0, 0, 0);
  return d;
}

const PRESETS: { label: string; build: () => Date }[] = [
  { label: "In 1 hour", build: () => addHours(1) },
  { label: "In 3 hours", build: () => addHours(3) },
  { label: "Tomorrow 10am", build: tomorrowAt10 },
  { label: "Next week", build: nextWeekAt10 },
];

export function FollowUpModal({ visible, initial, onCancel, onConfirm }: FollowUpModalProps) {
  const [when, setWhen] = useState<Date>(() =>
    initial ? new Date(initial * 1000) : tomorrowAt10(),
  );
  // Android's pickers are dialogs rather than inline views, and it has no
  // combined datetime mode, so each half is opened on demand.
  const [androidPicker, setAndroidPicker] = useState<"date" | "time" | null>(null);

  // Reopening the sheet should not inherit whatever was left over from the
  // lead before it.
  useEffect(() => {
    if (visible) setWhen(initial ? new Date(initial * 1000) : tomorrowAt10());
  }, [visible, initial]);

  function onChange(event: DateTimePickerEvent, picked?: Date) {
    if (Platform.OS === "android") {
      setAndroidPicker(null);
      if (event.type === "dismissed" || !picked) return;
      // Keep the half the user was not editing.
      const next = new Date(when);
      if (androidPicker === "date") {
        next.setFullYear(picked.getFullYear(), picked.getMonth(), picked.getDate());
      } else {
        next.setHours(picked.getHours(), picked.getMinutes(), 0, 0);
      }
      setWhen(next);
      return;
    }
    if (picked) setWhen(picked);
  }

  const isPast = when.getTime() <= Date.now();

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable style={s.backdrop} onPress={onCancel}>
        {/* Swallow taps inside the sheet so only the backdrop dismisses. */}
        <Pressable style={s.sheet} onPress={() => {}}>
          <ScrollView bounces={false}>
            <Title>Schedule follow-up</Title>
            <Body faint style={{ marginTop: spacing.xs }}>
              When should this lead come back?
            </Body>

            <View style={s.chosen}>
              <Label>Coming back</Label>
              <Body style={s.chosenValue}>{formatDateTime(Math.floor(when.getTime() / 1000))}</Body>
            </View>

            <Label style={{ marginTop: spacing.lg }}>Quick pick</Label>
            <View style={s.presets}>
              {PRESETS.map((p) => (
                <Pressable key={p.label} style={s.chip} onPress={() => setWhen(p.build())}>
                  <Body style={s.chipText}>{p.label}</Body>
                </Pressable>
              ))}
            </View>

            <Label style={{ marginTop: spacing.lg }}>Or pick a time</Label>
            {Platform.OS === "ios" ? (
              <DateTimePicker
                value={when}
                mode="datetime"
                display="spinner"
                minimumDate={new Date()}
                onChange={onChange}
                themeVariant="dark"
                style={s.iosPicker}
              />
            ) : (
              <View style={s.androidRow}>
                <Button
                  label="Date"
                  icon="calendar"
                  variant="secondary"
                  size="sm"
                  onPress={() => setAndroidPicker("date")}
                />
                <Button
                  label="Time"
                  icon="time"
                  variant="secondary"
                  size="sm"
                  onPress={() => setAndroidPicker("time")}
                />
              </View>
            )}

            {androidPicker ? (
              <DateTimePicker
                value={when}
                mode={androidPicker}
                display="default"
                minimumDate={androidPicker === "date" ? new Date() : undefined}
                onChange={onChange}
              />
            ) : null}

            {isPast ? (
              <Body style={s.warning}>That time has already passed — pick a later one.</Body>
            ) : null}

            <View style={s.actions}>
              <Button label="Cancel" variant="secondary" onPress={onCancel} style={{ flex: 1 }} />
              <Button
                label="Schedule"
                icon="checkmark"
                disabled={isPast}
                onPress={() => onConfirm(Math.floor(when.getTime() / 1000))}
                style={{ flex: 1 }}
              />
            </View>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "#000000AA",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderTopWidth: 1,
    borderColor: colors.border,
    padding: spacing.xl,
    paddingBottom: spacing.xxl,
    maxHeight: "88%",
  },
  chosen: {
    marginTop: spacing.lg,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chosenValue: {
    fontSize: 18,
    fontWeight: "700",
    color: colors.primary,
    marginTop: 2,
  },
  presets: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  chip: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surfaceMuted,
  },
  chipText: { fontSize: 13, fontWeight: "600" },
  iosPicker: { alignSelf: "stretch" },
  androidRow: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm },
  warning: { color: colors.warning, fontSize: 13, marginTop: spacing.sm },
  actions: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.xl },
});
