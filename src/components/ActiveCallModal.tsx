import { Ionicons } from "@expo/vector-icons";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { Body, Button, Title } from "@/components/ui";
import { addressLines, formatTimer } from "@/lib/format";
import { colors, radius, spacing, type } from "@/theme";

/**
 * The call, while it is happening.
 *
 * Only Twilio calls reach this: the OS dialer takes the app off screen, so
 * there is nothing to show for one. The point is that the person on the other
 * end is in front of you — name, company, number, where they are — without
 * leaving the call to go looking for it.
 *
 * The state line is driven by Twilio's own event names rather than an invented
 * vocabulary, so what is shown is exactly what the SDK reported.
 */

export type ActiveCallLead = {
  fullName: string | null;
  company: string | null;
  phoneDisplay: string;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
};

export type ActiveCallModalProps = {
  visible: boolean;
  lead: ActiveCallLead | null;
  /** Seconds since the call was placed. */
  elapsed: number;
  /** True while the token is being fetched and connect() is in flight. */
  starting?: boolean;
  /** Twilio's last reported event, e.g. "ringing" / "connected". */
  providerStatus?: string | null;
  /** Set once Twilio reports the call answered. */
  answeredAt?: number | null;
  onHangUp: () => void;
  /** Leaves the call running and returns to the dialer. */
  onHide: () => void;
};

type Phase = "starting" | "ringing" | "connected" | "reconnecting" | "ended" | "failed";

/**
 * Twilio's event names, in the words someone on a call would use.
 *
 * Each phase gets its own colour and caption so the three moments that matter
 * — it is ringing, they picked up, it is over — are distinguishable at a
 * glance rather than by reading a status string.
 */
function describeState(
  providerStatus: string | null | undefined,
  answered: boolean,
  starting: boolean,
): { phase: Phase; label: string; caption: string; tone: string } {
  const status = (providerStatus ?? "").toLowerCase();

  if (status.includes("connectfailure")) {
    return { phase: "failed", label: "Could not connect", caption: "The call did not go through", tone: colors.danger };
  }
  if (status.includes("disconnected")) {
    return { phase: "ended", label: "Call ended", caption: "Record what happened", tone: colors.textMuted };
  }
  if (status.includes("reconnecting")) {
    return { phase: "reconnecting", label: "Reconnecting…", caption: "The connection dropped", tone: colors.warning };
  }
  if (status.includes("connected") || answered) {
    return { phase: "connected", label: "Connected", caption: "They picked up", tone: colors.success };
  }
  if (status.includes("ringing")) {
    return { phase: "ringing", label: "Ringing…", caption: "Their phone is ringing", tone: colors.warning };
  }
  if (starting) {
    return { phase: "starting", label: "Starting call…", caption: "Connecting to Twilio", tone: colors.textFaint };
  }
  return { phase: "starting", label: "Dialing…", caption: "Placing the call", tone: colors.textFaint };
}

export function ActiveCallModal({
  visible,
  lead,
  elapsed,
  starting,
  providerStatus,
  answeredAt,
  onHangUp,
  onHide,
}: ActiveCallModalProps) {
  if (!lead) return null;

  const state = describeState(providerStatus, Boolean(answeredAt), Boolean(starting));
  const where = addressLines(lead);

  // Once they pick up, the number that matters is how long they have been
  // talking, not how long ago the call was placed.
  const talkSeconds =
    answeredAt && state.phase === "connected"
      ? Math.max(0, Math.floor(Date.now() / 1000) - answeredAt)
      : elapsed;
  const showTimer = state.phase !== "starting";

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onHide}>
      <View style={s.backdrop}>
        <View style={s.sheet}>
          <View style={s.grabberRow}>
            <Pressable onPress={onHide} hitSlop={12} style={s.grabberHit}>
              <Ionicons name="chevron-down" size={22} color={colors.textFaint} />
            </Pressable>
          </View>

          <View style={s.stateRow}>
            <View style={[s.pulse, { backgroundColor: state.tone }]} />
            <View style={{ flex: 1 }}>
              <Body style={{ fontSize: 14, fontWeight: "700", color: state.tone }}>
                {state.label}
              </Body>
              <Body faint style={{ fontSize: 11 }}>
                {state.caption}
              </Body>
            </View>
            {/* No timer until the call is real; a clock ticking on a call
              * that never rang is the thing that made this look live. */}
            {showTimer ? (
              <Body style={{ fontSize: 17, ...type.tabular }}>{formatTimer(talkSeconds)}</Body>
            ) : null}
          </View>

          <Title style={{ fontSize: 28, marginTop: spacing.lg }}>
            {lead.fullName || "Unnamed lead"}
          </Title>

          {lead.company ? (
            <Body muted style={{ fontSize: 15, marginTop: 2 }} numberOfLines={1}>
              {lead.company}
            </Body>
          ) : null}

          <Body style={{ fontSize: 18, marginTop: spacing.sm, ...type.tabular }}>
            {lead.phoneDisplay}
          </Body>

          {where.length > 0 ? (
            <View style={s.addressRow}>
              <Ionicons
                name="location-outline"
                size={15}
                color={colors.textFaint}
                style={{ marginTop: 3 }}
              />
              <View style={{ flex: 1 }}>
                {where.map((line, i) => (
                  <Body key={line} muted={i === 0} faint={i > 0} style={{ fontSize: 15 }}>
                    {line}
                  </Body>
                ))}
              </View>
            </View>
          ) : null}

          <Button
            label={
              state.phase === "ended" || state.phase === "failed"
                ? "Close"
                : state.phase === "starting"
                  ? "Cancel"
                  : "End call"
            }
            icon={state.phase === "ended" || state.phase === "failed" ? "checkmark" : "call"}
            variant={state.phase === "ended" || state.phase === "failed" ? "secondary" : "danger"}
            size="lg"
            fullWidth
            onPress={onHangUp}
            style={{ marginTop: spacing.xl }}
          />
          {state.phase === "ended" || state.phase === "failed" ? null : (
            <Pressable onPress={onHide} hitSlop={10} style={{ marginTop: spacing.md }}>
              <Body faint style={{ fontSize: 13, textAlign: "center" }}>
                Keep the call and go back
              </Body>
            </Pressable>
          )}
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  grabberRow: { alignItems: "center", marginBottom: spacing.xs },
  grabberHit: { paddingHorizontal: spacing.xl },
  stateRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  pulse: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.warning },
  addressRow: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: spacing.sm },
});
