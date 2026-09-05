import { StyleSheet, View } from "react-native";
import { Body } from "@/components/ui";
import { coworkerColor, parseCoworkerNotes } from "@/lib/imports/coworkers";
import { colors, radius, spacing } from "@/theme";

/**
 * What colleagues already wrote against this lead.
 *
 * A shared call sheet carries a column per person, headed by their initials,
 * holding their own shorthand. Sitting directly above the call button, it
 * answers "has anyone already tried this one?" in the second before dialing,
 * which is when it matters.
 *
 * The shorthand is shown exactly as written. "na" is theirs to mean, and
 * translating it into this app's outcomes would be inventing a record nobody
 * actually made.
 */

/**
 * One colour per colleague, picked by their initials.
 *
 * Chosen from the theme rather than generated, so every badge stays legible
 * against the app's own surfaces, and a colleague keeps the same colour on
 * every lead they appear on.
 */
const PALETTE = [
  colors.primary,
  colors.success,
  colors.warning,
  colors.danger,
  colors.textMuted,
];

export function CoworkerNotes({ stored }: { stored: string | null | undefined }) {
  const notes = parseCoworkerNotes(stored);
  const people = Object.keys(notes).sort();

  if (people.length === 0) return null;

  return (
    <View style={s.wrap}>
      <Body faint style={{ fontSize: 11, fontWeight: "700", letterSpacing: 0.4 }}>
        NOTES FROM THE TEAM
      </Body>

      <View style={s.row}>
        {people.map((who) => {
          const tone = coworkerColor(who, PALETTE);
          return (
            <View key={who} style={[s.chip, { borderColor: tone }]}>
              <View style={[s.initials, { backgroundColor: tone }]}>
                <Body style={s.initialsText}>{who}</Body>
              </View>
              <Body style={{ fontSize: 13, fontWeight: "600" }}>{notes[who]}</Body>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginBottom: spacing.md, gap: spacing.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingRight: spacing.md,
    paddingVertical: 3,
    paddingLeft: 3,
    borderRadius: radius.pill,
    borderWidth: 1,
    backgroundColor: colors.surfaceMuted,
  },
  initials: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  initialsText: { fontSize: 11, fontWeight: "800", color: "#FFFFFF", letterSpacing: 0.5 },
});
