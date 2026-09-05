import { Ionicons } from "@expo/vector-icons";
import { StyleSheet, View } from "react-native";
import { Body, Button, Card } from "@/components/ui";
import { endingFromMessage } from "@/lib/calling/endings";
import { formatTimer } from "@/lib/format";
import { colors, radius, spacing, type } from "@/theme";

/**
 * The call, tracked in place on the dialer.
 *
 * Everything worth seeing mid-call — who they are, their number, where they
 * are — is already on this screen, so the call reports itself here rather than
 * behind a sheet that covers it.
 *
 * The state comes from Twilio's own events, and each phase has its own colour
 * and caption so the three moments that matter — ringing, picked up, over —
 * are distinguishable at a glance.
 */

type Phase = "starting" | "ringing" | "connected" | "reconnecting" | "ended" | "failed";

export type CallProgressProps = {
  /** True while the token is being fetched and connect() is in flight. */
  starting?: boolean;
  /** Twilio's last reported event, e.g. "ringing" / "connected". */
  providerStatus?: string | null;
  /** Set once Twilio reports the call answered. */
  answeredAt?: number | null;
  /** Set the moment the call dropped. Once present, the call is over. */
  endedAt?: number | null;
  /** Twilio's reason, as stored on the attempt. */
  errorMessage?: string | null;
  /** Seconds since the call was placed, frozen by the dialer once it ends. */
  elapsed: number;
  onHangUp: () => void;
  onRedial: () => void;
};

function describeState(
  providerStatus: string | null | undefined,
  answered: boolean,
  starting: boolean,
  ended: boolean,
): { phase: Phase; label: string; caption: string; tone: string } {
  const status = (providerStatus ?? "").toLowerCase();

  if (status.includes("connectfailure")) {
    return {
      phase: "failed",
      label: "Could not connect",
      caption: "The call did not go through",
      tone: colors.danger,
    };
  }

  // An ended call outranks every other signal. `answeredAt` stays set after a
  // call drops, so without this a finished call still read as connected.
  if (ended || status.includes("disconnected")) {
    return {
      phase: "ended",
      label: "Call ended",
      caption: "Record what happened below",
      tone: colors.danger,
    };
  }

  if (status.includes("reconnecting")) {
    return {
      phase: "reconnecting",
      label: "Reconnecting…",
      caption: "The connection dropped",
      tone: colors.warning,
    };
  }
  if (status.includes("connected") || answered) {
    return { phase: "connected", label: "Connected", caption: "They picked up", tone: colors.success };
  }
  if (status.includes("ringing")) {
    return {
      phase: "ringing",
      label: "Ringing…",
      caption: "Their phone is ringing",
      tone: colors.warning,
    };
  }
  if (starting) {
    return {
      phase: "starting",
      label: "Starting call…",
      caption: "Connecting to Twilio",
      tone: colors.textFaint,
    };
  }
  return { phase: "starting", label: "Dialing…", caption: "Placing the call", tone: colors.textFaint };
}

export function CallProgress({
  starting,
  providerStatus,
  answeredAt,
  endedAt,
  errorMessage,
  elapsed,
  onHangUp,
  onRedial,
}: CallProgressProps) {
  const base = describeState(
    providerStatus,
    Boolean(answeredAt),
    Boolean(starting),
    Boolean(endedAt),
  );

  /**
   * A finished call says why it finished.
   *
   * Most endings are not faults — no answer, busy, declined — so they read in
   * those words and in a colour that does not shout, leaving red for something
   * that genuinely went wrong.
   */
  const ending = base.phase === "failed" || base.phase === "ended" ? endingFromMessage(errorMessage) : null;
  const state = ending
    ? {
        phase: base.phase,
        label: ending.label,
        detail: ending.detail,
        tone: ending.fault ? colors.danger : colors.textMuted,
      }
    : { phase: base.phase, label: base.label, detail: base.caption, tone: base.tone };

  const over = state.phase === "ended" || state.phase === "failed";

  // Once they pick up, the number that matters is how long they have been
  // talking. After the call ends the dialer has frozen `elapsed` already.
  const seconds =
    answeredAt && !endedAt && state.phase === "connected"
      ? Math.max(0, Math.floor(Date.now() / 1000) - answeredAt)
      : answeredAt && endedAt
        ? Math.max(0, endedAt - answeredAt)
        : elapsed;

  return (
    <Card style={[s.card, { borderColor: state.tone }]}>
      <View style={s.headerRow}>
        <View style={[s.dot, { backgroundColor: state.tone }]} />
        <View style={{ flex: 1 }}>
          <Body style={{ fontSize: 15, fontWeight: "700", color: state.tone }}>{state.label}</Body>
          <Body faint style={{ fontSize: 12 }}>
            {state.detail}
          </Body>
        </View>
        {/* No clock until the call is real; one ticking on a call that never
          * rang is what made a dead call look live. */}
        {state.phase === "starting" ? null : (
          <Body style={s.timer}>{formatTimer(seconds)}</Body>
        )}
      </View>

      <View style={s.actions}>
        {over ? (
          <Button
            label="Redial"
            icon="refresh"
            variant="secondary"
            onPress={onRedial}
            style={{ flex: 1 }}
          />
        ) : (
          <Button
            label="Hang up"
            icon="call"
            variant="danger"
            onPress={onHangUp}
            style={{ flex: 1 }}
          />
        )}
      </View>

      {over ? null : (
        <View style={s.hintRow}>
          <Ionicons name="information-circle-outline" size={13} color={colors.textFaint} />
          <Body faint style={{ fontSize: 11, flex: 1 }}>
            Hanging up leaves the attempt open so you can still record the outcome.
          </Body>
        </View>
      )}
    </Card>
  );
}

const s = StyleSheet.create({
  card: { padding: spacing.md, borderWidth: 1, borderRadius: radius.md },
  headerRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  dot: { width: 10, height: 10, borderRadius: 5 },
  timer: { fontSize: 20, fontWeight: "700", ...type.tabular },
  actions: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.md },
  hintRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: spacing.sm },
});
