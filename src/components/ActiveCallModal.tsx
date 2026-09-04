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

/** Twilio's event names, in the words someone on a call would use. */
function describeState(providerStatus?: string | null, answered?: boolean): string {
  const status = (providerStatus ?? "").toLowerCase();
  if (status.includes("reconnecting")) return "Reconnecting…";
  if (status.includes("connected") || answered) return "Connected";
  if (status.includes("ringing")) return "Ringing…";
  if (status.includes("connectfailure")) return "Could not connect";
  if (status.includes("disconnected")) return "Call ended";
  return "Dialing…";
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

  const state = starting ? "Starting call…" : describeState(providerStatus, Boolean(answeredAt));
  const live = state === "Connected" || state === "Reconnecting…";
  const where = addressLines(lead);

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
            <View style={[s.pulse, live && { backgroundColor: colors.success }]} />
            <Body muted style={{ fontSize: 13, fontWeight: "600" }}>
              {state}
            </Body>
            {/* No timer until the call is real; a clock ticking on a call
              * that never rang is the thing that made this look live. */}
            {starting ? null : (
              <Body style={{ marginLeft: "auto", fontSize: 15, ...type.tabular }}>
                {formatTimer(elapsed)}
              </Body>
            )}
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
            label={starting ? "Cancel" : "End call"}
            icon="call"
            variant="danger"
            size="lg"
            fullWidth
            onPress={onHangUp}
            style={{ marginTop: spacing.xl }}
          />
          <Pressable onPress={onHide} hitSlop={10} style={{ marginTop: spacing.md }}>
            <Body faint style={{ fontSize: 13, textAlign: "center" }}>
              Keep the call and go back
            </Body>
          </Pressable>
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
