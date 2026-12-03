import { Ionicons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors, spacing } from "@/theme";

/**
 * The bottom sheet every Import setting opens in: a title, an optional back
 * arrow for two-step sheets, the body, and a footer that stays put while the
 * body scrolls. Same slide-up modal as the other sheets in the app, in the
 * dark HUD colours.
 */
export function Sheet({
  visible,
  title,
  onClose,
  onBack,
  children,
  footer,
  tall,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  /** Shows a back arrow, for the second step of a sheet. */
  onBack?: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** Most of the screen, for long lists. Otherwise sized to the content. */
  tall?: boolean;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onBack ?? onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <Pressable style={s.backdrop} onPress={onClose} accessibilityLabel="Close">
          {/* Swallow taps on the sheet itself so they don't close it. */}
          <Pressable
            style={[s.sheet, tall ? { height: "88%" } : { maxHeight: "88%" }, { paddingBottom: insets.bottom + spacing.md }]}
            onPress={() => {}}
          >
            <View style={s.grabber} />
            <View style={s.header}>
              {onBack ? (
                <Pressable onPress={onBack} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back">
                  <Ionicons name="chevron-back" size={22} color={colors.neon} />
                </Pressable>
              ) : null}
              <Text style={s.title} numberOfLines={1} accessibilityRole="header">
                {title}
              </Text>
              <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={22} color={colors.hudMuted} />
              </Pressable>
            </View>
            <View style={tall ? { flex: 1 } : { flexShrink: 1 }}>{children}</View>
            {footer ? <View style={s.footer}>{footer}</View> : null}
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** One choice in a sheet: a radio, a label, a line of explanation. */
export function SheetOption({
  label,
  detail,
  selected,
  onPress,
}: {
  label: string;
  detail?: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [s.option, selected && s.optionOn, pressed && { opacity: 0.75 }]}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
    >
      <Ionicons
        name={selected ? "radio-button-on" : "radio-button-off"}
        size={20}
        color={selected ? colors.neon : colors.hudMuted}
      />
      <View style={{ flex: 1 }}>
        <Text style={s.optionLabel} numberOfLines={1}>
          {label}
        </Text>
        {detail ? <Text style={s.optionDetail}>{detail}</Text> : null}
      </View>
    </Pressable>
  );
}

export const sheetStyles = StyleSheet.create({
  /** Search boxes and text fields inside a sheet. */
  input: {
    backgroundColor: colors.hudBackground,
    borderWidth: 1,
    borderColor: colors.hudBorder,
    borderRadius: 14,
    color: colors.text,
    fontSize: 15,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  caps: { color: colors.hudMuted, fontSize: 11, fontWeight: "700", letterSpacing: 2, marginTop: spacing.md, marginBottom: 6 },
  muted: { color: colors.hudMuted, fontSize: 13 },
  link: { color: colors.neon, fontSize: 14, fontWeight: "700" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hudBorder,
  },
  rowTitle: { color: colors.text, fontSize: 15 },
  rowDetail: { color: colors.hudMuted, fontSize: 12, marginTop: 2 },
});

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: colors.hudCard,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: colors.hudBorder,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
  },
  grabber: {
    alignSelf: "center",
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.hudBorder,
    marginBottom: spacing.sm,
  },
  header: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginBottom: spacing.md },
  title: { flex: 1, color: colors.text, fontSize: 19, fontWeight: "700" },
  footer: { paddingTop: spacing.md, gap: spacing.sm },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.hudBorder,
    marginBottom: spacing.sm,
  },
  optionOn: { borderColor: colors.neon, backgroundColor: colors.neonFaint },
  optionLabel: { color: colors.text, fontSize: 15, fontWeight: "600" },
  optionDetail: { color: colors.hudMuted, fontSize: 12, marginTop: 2 },
});
