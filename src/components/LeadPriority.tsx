import { StyleSheet, View } from "react-native";
import { Body, PriorityBadge } from "@/components/ui";
import type { LeadPriority } from "@/lib/dialing/priority";
import { colors, radius, spacing, type } from "@/theme";

/**
 * Why this lead is where it is in the queue.
 *
 * The ranking is an estimate built partly from someone else's shorthand, so it
 * shows its work: the tier a caller acts on, the estimated pickup chance that
 * separates two leads in the same tier, what the lead's outcome currently is
 * and which source says so, and the counts behind the number.
 *
 * `source` matters more than it looks. A comment carries no reliable date, so
 * "Voicemail" read off the sheet is not the same claim as "Voicemail" recorded
 * by this app — the first says a mailbox answered at some point, the second
 * says it answered on a call we made. Labelling them apart is what keeps the
 * panel from implying an order the data cannot support.
 */

const SOURCE_LABELS: Record<LeadPriority["currentOutcome"]["source"], string> = {
  call: "from our call",
  comment: "from the team notes",
  none: "",
};

export function PriorityPanel({
  priority,
  maxAttempts,
  detailed = false,
}: {
  priority: LeadPriority;
  /** Shows the attempt count against its allowance when given. */
  maxAttempts?: number;
  /** Include the score breakdown and every comment read. */
  detailed?: boolean;
}) {
  const source = SOURCE_LABELS[priority.currentOutcome.source];

  return (
    <View style={s.wrap}>
      <View style={s.headRow}>
        <PriorityBadge priority={priority} />
        {/* Allowed to wrap: with nothing recognised, this is the note itself. */}
        <Body style={{ fontSize: 13, flexShrink: 1 }}>
          {priority.currentOutcome.label}
          {source ? <Body faint style={{ fontSize: 12 }}>{` ${source}`}</Body> : null}
        </Body>
      </View>

      <Body faint style={{ fontSize: 12 }}>
        {priority.attempts === 0
          ? "No attempts from this app yet"
          : `${priority.attempts} attempt${priority.attempts === 1 ? "" : "s"}${
              maxAttempts ? ` of ${maxAttempts}` : ""
            } from this app`}
      </Body>

      <Body muted style={{ fontSize: 12 }}>
        {priority.reason}
      </Body>

      {detailed ? <PriorityBreakdown priority={priority} /> : null}
    </View>
  );
}

/**
 * The working behind the estimate: the overall rate, what this lead's group
 * moves it by, and every comment read along the way.
 */
export function PriorityBreakdown({ priority }: { priority: LeadPriority }) {
  return (
    <>
      {/* The overall rate, then what this lead's group moves it by, in
        * percentage points — the lines add up to the estimate below. */}
      {priority.factors.length > 0 ? (
        <View style={s.factors}>
          {priority.factors.map((factor, i) => (
            <View key={factor.label} style={s.factorRow}>
              <Body faint style={{ fontSize: 12, flex: 1 }}>
                {factor.label}
              </Body>
              <Body
                style={{
                  fontSize: 12,
                  ...type.tabular,
                  color:
                    i === 0
                      ? colors.textMuted
                      : factor.points > 0
                        ? colors.success
                        : factor.points < 0
                          ? colors.danger
                          : colors.textFaint,
                }}
              >
                {i === 0 ? `${factor.points}%` : `${factor.points > 0 ? "+" : ""}${factor.points} pts`}
              </Body>
            </View>
          ))}
          <View style={s.factorRow}>
            <Body style={{ fontSize: 12, fontWeight: "700", flex: 1 }}>Estimated pickup chance</Body>
            <Body style={{ fontSize: 12, fontWeight: "700", ...type.tabular }}>
              {priority.score}%
            </Body>
          </View>
        </View>
      ) : null}

      {/* Every comment read, so a note this app does not understand is visible
        * rather than silently counted as nothing. */}
      {priority.signals.length > 0 ? (
        <View style={{ gap: 2 }}>
          <Body faint style={{ fontSize: 11, fontWeight: "700", letterSpacing: 0.4 }}>
            COMMENTS READ
          </Body>
          {priority.signals.map((signal, i) => (
            <Body key={`${signal.raw}-${i}`} faint style={{ fontSize: 12 }}>
              {`"${signal.raw}" → ${
                signal.kind === "unknown" ? "no known meaning, counted as neutral" : signal.kind.replace(/_/g, " ")
              }`}
            </Body>
          ))}
        </View>
      ) : null}
    </>
  );
}

const s = StyleSheet.create({
  wrap: {
    gap: spacing.xs,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
  headRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  factors: {
    gap: 2,
    marginTop: spacing.xs,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  factorRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
});
