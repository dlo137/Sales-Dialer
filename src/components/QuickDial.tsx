import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { Body, Button, Card, Input, SectionHeader } from "@/components/ui";
import { formatPhoneForDisplay } from "@/lib/phone";
import { dialNumber, endQuickDial } from "@/services/calls";
import { colors, radius, spacing, type } from "@/theme";

/**
 * Calling a number that is not in a list.
 *
 * Everything else in the app dials a lead, which is what makes attempts and
 * history worth keeping. This is for the number someone reads out mid-session:
 * it goes through the same provider and the same Do Not Call check, but writes
 * no attempt row, because there is no lead for one to belong to. The panel
 * says so rather than leaving it to be discovered later.
 */
export function QuickDial({ onClose }: { onClose: () => void }) {
  const [number, setNumber] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);

  async function call() {
    setBusy(true);
    setStatus(null);

    const result = await dialNumber(number, (update) => {
      if (update.providerStatus) setStatus(update.providerStatus);
      // A call that ends releases the panel back to the keypad.
      if (update.endedAt) setLive(false);
    });

    setBusy(false);

    if (!result.ok) {
      Alert.alert("Cannot call", result.message);
      return;
    }

    setLive(true);
    setStatus("ringing");
  }

  async function hangUp() {
    await endQuickDial();
    setLive(false);
    setStatus(null);
  }

  return (
    <Card style={s.card}>
      <SectionHeader
        right={
          <Ionicons name="close" size={18} color={colors.textFaint} onPress={onClose} />
        }
      >
        Dial a number
      </SectionHeader>

      <Input
        value={number}
        onChangeText={setNumber}
        placeholder="Phone number"
        keyboardType="phone-pad"
        autoCorrect={false}
        editable={!live}
        style={{ marginTop: spacing.xs, fontSize: 18, ...type.tabular }}
      />

      {number.trim() ? (
        <Body faint style={{ fontSize: 12, marginTop: 4 }}>
          {formatPhoneForDisplay(null, number)}
        </Body>
      ) : null}

      {live ? (
        <View style={s.liveRow}>
          <View style={s.dot} />
          <Body style={{ flex: 1, fontSize: 13, fontWeight: "600", color: colors.success }}>
            {status === "connected" ? "Connected" : "Calling…"}
          </Body>
        </View>
      ) : null}

      <Button
        label={live ? "Hang up" : "Call"}
        icon="call"
        variant={live ? "danger" : "primary"}
        fullWidth
        loading={busy}
        disabled={!live && !number.trim()}
        onPress={() => void (live ? hangUp() : call())}
        style={{ marginTop: spacing.md }}
      />

      <Body faint style={{ fontSize: 11, marginTop: spacing.sm }}>
        Not saved to a list — no attempt or history is recorded. Do Not Call numbers are still
        blocked.
      </Body>
    </Card>
  );
}

const s = StyleSheet.create({
  card: { padding: spacing.md, marginBottom: spacing.md, borderWidth: 1, borderColor: colors.border },
  liveRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.md },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.success },
});

/** Round action button that opens the panel, pinned to the body's corner. */
export const quickDialFab = StyleSheet.create({
  fab: {
    position: "absolute",
    right: spacing.lg,
    bottom: spacing.lg,
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.primary,
    // Keeps it legible over a scrolling list on both themes.
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 5,
  },
  radius: { borderRadius: radius.pill },
});
