import { Ionicons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { GlowCard, StatusBadge } from "@/components/ui";
import { explainPriority } from "@/lib/dialing/explainPriority";
import type { StatusTone } from "@/lib/dialing/callStatus";
import type { LeadRow } from "@/services/leads";
import { colors, spacing, type } from "@/theme";

const TONE: Record<StatusTone, { fg: string; border: string; fill: string }> = {
  accent: { fg: colors.bubbleAccent, border: colors.accentRing, fill: colors.keyGhostFill },
  warning: { fg: colors.warning, border: colors.warningRing, fill: colors.warningFaint },
  danger: { fg: colors.danger, border: colors.danger, fill: colors.dangerSoft },
};

/**
 * The lead being worked: call state and what's left, who they are and how to
 * reach them, the details behind the pick, and (as children) the call section.
 */
export function LeadCard({
  lead,
  remaining,
  status,
  paused,
  attemptNumber,
  maxAttempts,
  addressBlock,
  priorityOpen,
  onTogglePriority,
  onOpenLead,
  onCallPrimary,
  onCallSecondary,
  onOpenMap,
  onEmail,
  children,
}: {
  lead: LeadRow;
  remaining: number;
  status: { label: string; tone: StatusTone };
  paused: boolean;
  attemptNumber: number;
  maxAttempts: number;
  addressBlock: string[];
  priorityOpen: boolean;
  onTogglePriority: () => void;
  onOpenLead: () => void;
  onCallPrimary: () => void;
  onCallSecondary: () => void;
  onOpenMap: () => void;
  onEmail: () => void;
  /** The call section, under the divider. */
  children: ReactNode;
}) {
  const tone = TONE[status.tone];
  const isDnc = lead.isDnc || lead.status === "dnc";
  const pickup = lead.priority.excluded ? "—" : `${lead.priority.score}%`;

  return (
    <GlowCard radius={22} style={s.card} contentStyle={s.content}>
      {/* Status, and how much of the list is left */}
      <View style={s.topRow}>
        <View
          style={[s.pill, { borderColor: tone.border, backgroundColor: tone.fill }]}
          accessibilityLiveRegion="polite"
          accessibilityLabel={`Call status: ${status.label}`}
        >
          <View style={[s.dot, { backgroundColor: tone.fg }]} />
          <Text style={[s.pillText, { color: tone.fg }]}>{status.label}</Text>
        </View>
        <Text style={s.left}>{remaining.toLocaleString()} left</Text>
      </View>

      {/* Who */}
      <View style={s.nameRow}>
        <Text style={s.name}>{lead.fullName || "Unnamed lead"}</Text>
        <Pressable onPress={onOpenLead} hitSlop={10} accessibilityRole="link" accessibilityLabel="Open the lead">
          <Ionicons name="open-outline" size={18} color={colors.textFaint} />
        </Pressable>
      </View>

      {lead.company ? (
        <Text style={s.company} numberOfLines={1}>
          {lead.company}
        </Text>
      ) : null}

      <Pressable onPress={onCallPrimary} disabled={paused} accessibilityRole="button" accessibilityHint="Calls this number">
        <Text style={s.phone}>{lead.phoneDisplay || "No phone number"}</Text>
      </Pressable>

      {lead.phoneSecondaryDisplay ? (
        <Pressable onPress={onCallSecondary} disabled={paused} hitSlop={6} accessibilityRole="button">
          <Text style={s.alt}>Alt · {lead.phoneSecondaryDisplay}</Text>
        </Pressable>
      ) : null}

      {/* Where they are. Tapping opens it in the phone's maps app. */}
      {addressBlock.length > 0 ? (
        <Pressable onPress={onOpenMap} hitSlop={6} style={s.addressRow} accessibilityRole="link">
          <Ionicons name="location-outline" size={16} color={colors.hudMuted} style={{ marginTop: 2 }} />
          <View style={{ flex: 1 }}>
            {addressBlock.map((line) => (
              <Text key={line} style={s.address} numberOfLines={2}>
                {line}
              </Text>
            ))}
          </View>
        </Pressable>
      ) : null}

      {lead.email ? (
        <Pressable onPress={onEmail} accessibilityRole="link">
          <Text style={s.email}>{lead.email}</Text>
        </Pressable>
      ) : null}

      {/* Do Not Call is never folded away. */}
      {isDnc && !priorityOpen ? (
        <View style={s.badges}>
          <StatusBadge status={lead.status} isDnc={lead.isDnc} />
        </View>
      ) : null}

      {/* Why the queue picked this lead, folded behind one line */}
      <Pressable
        onPress={onTogglePriority}
        style={s.detailsRow}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityState={{ expanded: priorityOpen }}
        accessibilityHint="Shows why this lead was picked"
      >
        <Text style={s.details}>
          Attempt {attemptNumber} of {maxAttempts} · {pickup} pickup
        </Text>
        <Ionicons name={priorityOpen ? "chevron-up" : "chevron-down"} size={15} color={colors.textFaint} />
      </Pressable>

      {priorityOpen ? (
        <View style={s.detailsBody}>
          {explainPriority(lead.priority, { number: attemptNumber, max: maxAttempts }).map((line) => (
            <View key={line.label} style={s.explainRow}>
              <Text style={s.explainLabel}>{line.label.toUpperCase()}</Text>
              <Text style={s.explainText}>{line.text}</Text>
            </View>
          ))}
          {isDnc ? (
            <View style={s.badges}>
              <StatusBadge status={lead.status} isDnc={lead.isDnc} />
            </View>
          ) : null}
        </View>
      ) : null}

      <View style={s.divider} />

      {children}
    </GlowCard>
  );
}

const s = StyleSheet.create({
  card: { marginHorizontal: spacing.lg, marginTop: spacing.lg },
  content: { padding: 18 },
  topRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 26,
    paddingHorizontal: 12,
    borderRadius: 13,
    borderWidth: 1.5,
  },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
  pillText: { fontSize: 12, fontWeight: "800", letterSpacing: 2 },
  left: { color: colors.hudMuted, fontSize: 14, ...type.tabular },
  nameRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm, marginTop: spacing.lg },
  name: { flexShrink: 1, color: colors.text, fontSize: 30, fontWeight: "700", lineHeight: 36 },
  company: { color: colors.hudMuted, fontSize: 15, marginTop: 2 },
  phone: { color: colors.hudMuted, fontSize: 20, marginTop: spacing.sm, ...type.tabular },
  alt: { color: colors.hudMuted, fontSize: 14, marginTop: 2, ...type.tabular },
  addressRow: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: spacing.sm },
  address: { color: colors.hudMuted, fontSize: 15 },
  email: { color: colors.hudMuted, fontSize: 14, marginTop: 4 },
  badges: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.sm },
  detailsRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: spacing.md },
  details: { flex: 1, color: colors.textFaint, fontSize: 13, ...type.tabular },
  detailsBody: {
    gap: spacing.md,
    marginTop: spacing.md,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.hudBorder,
    backgroundColor: colors.hudBackground,
  },
  explainRow: { gap: 3 },
  explainLabel: { color: colors.hudMuted, fontSize: 11, fontWeight: "700", letterSpacing: 1.5 },
  explainText: { color: colors.text, fontSize: 14, lineHeight: 20 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginVertical: spacing.lg },
});
