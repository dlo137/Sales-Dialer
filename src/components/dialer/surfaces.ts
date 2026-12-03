import { StyleSheet } from "react-native";
import { colors, spacing } from "@/theme";

/**
 * Shared pieces of the dialer's look that aren't a whole component: the quiet
 * card (no glow) the secondary sections sit on, and the section title.
 */
export const hud = StyleSheet.create({
  quietCard: {
    backgroundColor: colors.hudCard,
    borderWidth: 1,
    borderColor: colors.hudBorder,
    borderRadius: 16,
    padding: 14,
  },
  sectionTitle: { color: colors.text, fontSize: 19, fontWeight: "700" },
  /** Small uppercase labels: CALL TIMER, NOTES ON THIS LEAD. */
  capsLabel: { color: colors.hudMuted, fontSize: 12, fontWeight: "700", letterSpacing: 2.5 },
  /** The standard 16pt side margin. */
  inset: { marginHorizontal: spacing.lg },
});
