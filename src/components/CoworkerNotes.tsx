import { StyleSheet, View } from "react-native";
import { Body } from "@/components/ui";
import { coworkerColor, parseCoworkerNotes } from "@/lib/imports/coworkers";
import { colors, radius, spacing } from "@/theme";

/**
 * Everything already written on this lead, exactly as written.
 *
 * A shared call sheet carries a comments column, and often a column per person
 * headed by their initials. Both are shown here, whole, sitting directly above
 * the call button: "has anyone already tried this one, and what happened?" is
 * the question worth answering in the second before dialing.
 *
 * Shown verbatim and unconditionally. Whether this app recognises a note is
 * beside the point — "na" is theirs to mean, and a note it cannot read is
 * exactly the note a person most needs to see for themselves. The queue's
 * reading of them is reported separately, as a priority, where the reasoning
 * can be checked rather than mistaken for the note itself.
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

export function CoworkerNotes({
  stored,
  imported,
}: {
  /** The colleague columns, as stored (JSON keyed by initials). */
  stored: string | null | undefined;
  /** The sheet's own comments column, as imported. */
  imported?: string | null;
}) {
  const notes = parseCoworkerNotes(stored);
  const people = Object.keys(notes).sort();
  const comment = imported?.trim();

  return (
    <View style={s.wrap}>
      <Body faint style={{ fontSize: 11, fontWeight: "700", letterSpacing: 0.4 }}>
        NOTES ON THIS LEAD
      </Body>

      {/* Rendered even when empty. Showing nothing made "nobody has worked
        * this lead" and "the sheet's notes were never imported" look
        * identical, which is exactly the question worth answering here. */}
      {!comment && people.length === 0 ? (
        <Body faint style={{ fontSize: 12 }}>
          None on this lead. If the sheet had a comments column, or a column per
          person, re-import it to pick them up.
        </Body>
      ) : null}

      {comment ? (
        <View style={s.comment}>
          <Body style={{ fontSize: 13 }}>{comment}</Body>
        </View>
      ) : null}

      {people.length > 0 ? (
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
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginBottom: spacing.md, gap: spacing.sm },
  comment: {
    padding: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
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
