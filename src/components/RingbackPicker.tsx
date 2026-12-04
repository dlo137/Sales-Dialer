import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { Body } from "@/components/ui";
import { RINGBACK_LABELS, type RingbackSound } from "@/lib/calling/ringtone";
import { RINGBACK_CHOICES as CHOICES } from "@/services/settings";
import { colors, radius, spacing } from "@/theme";

/**
 * Picks what the caller hears while waiting for someone to pick up.
 *
 * A button carrying the current choice, which drops open into the list. It
 * lives on the Settings screen, with the rest of what a dialing session is
 * set up with — three hours of the same ring tone is its own kind of fatigue,
 * and this is where someone goes looking to change it.
 *
 * The dropdown is a transparent modal rather than an absolutely-positioned
 * panel: a panel inside a scroll view would be clipped by it, and every other
 * sheet in this app already opens this way.
 */

const DESCRIPTIONS: Record<RingbackSound, string> = {
  ring: "A plain ringing tone, looped",
  us_ring: "The standard North American ring: two seconds on, four off",
  uk_ring: "The British double ring: ring-ring, pause",
  euro_ring: "The single ring used across most of Europe",
  soft_pulse: "A low tone that gently swells and fades",
  chime: "Two soft bell notes, every few seconds",
  marimba: "Three rising wooden notes, every few seconds",
  rap: "Four tracks, one after the next, starting over at the end",
};

const ICONS: Record<RingbackSound, keyof typeof Ionicons.glyphMap> = {
  ring: "call-outline",
  us_ring: "call-outline",
  uk_ring: "call-outline",
  euro_ring: "call-outline",
  soft_pulse: "pulse-outline",
  chime: "notifications-outline",
  marimba: "musical-note-outline",
  rap: "musical-notes-outline",
};

export function RingbackPicker({
  value,
  onChange,
  style,
}: {
  value: RingbackSound;
  onChange: (sound: RingbackSound) => void;
  style?: object;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`Waiting sound: ${RINGBACK_LABELS[value]}. Tap to change.`}
        style={({ pressed }) => [
          s.button,
          pressed && { backgroundColor: colors.surfaceRaised },
          style,
        ]}
      >
        <Ionicons name={ICONS[value]} size={16} color={colors.textMuted} />
        <Body style={{ fontSize: 13, fontWeight: "600" }} numberOfLines={1}>
          {RINGBACK_LABELS[value]}
        </Body>
        <Ionicons name="chevron-down" size={14} color={colors.textFaint} />
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={s.backdrop} onPress={() => setOpen(false)}>
          {/* Swallow taps inside the sheet so only the backdrop dismisses. */}
          <Pressable style={s.sheet} onPress={() => {}}>
            <Body faint style={{ fontSize: 11, fontWeight: "700", letterSpacing: 0.4 }}>
              WHILE THE PHONE RINGS
            </Body>

            {CHOICES.map((choice) => {
              const active = choice === value;
              return (
                <Pressable
                  key={choice}
                  onPress={() => {
                    setOpen(false);
                    if (!active) onChange(choice);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    s.option,
                    active && { borderColor: colors.primary, backgroundColor: colors.primarySoft },
                    pressed && !active && { backgroundColor: colors.surfaceRaised },
                  ]}
                >
                  <Ionicons
                    name={ICONS[choice]}
                    size={18}
                    color={active ? colors.primary : colors.textMuted}
                  />
                  <View style={{ flex: 1 }}>
                    <Body style={{ fontSize: 15, fontWeight: "600" }}>
                      {RINGBACK_LABELS[choice]}
                    </Body>
                    <Body faint style={{ fontSize: 12 }}>
                      {DESCRIPTIONS[choice]}
                    </Body>
                  </View>
                  {active ? (
                    <Ionicons name="checkmark-circle" size={20} color={colors.primary} />
                  ) : null}
                </Pressable>
              );
            })}
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" },
  sheet: {
    gap: spacing.sm,
    padding: spacing.lg,
    paddingBottom: spacing.xxl,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderColor: colors.border,
  },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
});
