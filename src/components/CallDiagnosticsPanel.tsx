import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Body } from "@/components/ui";
import {
  formatCallDiagnostics,
  loadPersistedCallDiagnostics,
  subscribeToCallDiagnostics,
  type CallDiagnosticStep,
} from "@/lib/calling/diagnostics";
import { colors, radius, spacing, type } from "@/theme";

/**
 * The call, step by step, as it happens.
 *
 * Shown on the dialer while call diagnostics are switched on. Each row is a
 * stage and the gap since the one before it, which is what identifies the
 * stall: a long pause before "token request succeeded" is the token service, a
 * long pause after "voice.connect returned" is Twilio or the carrier.
 *
 * Copy puts the whole list on the clipboard so it can be pasted into a bug
 * report. Nothing here contains a token or a secret — the provider only ever
 * records a token's length.
 */
export function CallDiagnosticsPanel({ onClose }: { onClose?: () => void }) {
  const [steps, setSteps] = useState<CallDiagnosticStep[]>([]);
  const [copied, setCopied] = useState(false);

  useEffect(
    () =>
      subscribeToCallDiagnostics((live) => {
        // The live log is empty on a fresh launch, but the last attempt was
        // written through to the database — including one that ended in a
        // crash, which is the case most worth seeing.
        setSteps(live.length > 0 ? live : loadPersistedCallDiagnostics());
      }),
    [],
  );

  async function copy() {
    await Clipboard.setStringAsync(formatCallDiagnostics(steps));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <View style={s.panel}>
      <View style={s.header}>
        <Ionicons name="bug-outline" size={14} color={colors.textMuted} />
        <Body muted style={{ fontSize: 12, fontWeight: "700", flex: 1 }}>
          Call diagnostics
        </Body>
        <Pressable onPress={() => void copy()} hitSlop={8}>
          <Body style={{ fontSize: 12, fontWeight: "600", color: colors.primary }}>
            {copied ? "Copied" : "Copy"}
          </Body>
        </Pressable>
        {onClose ? (
          <Pressable onPress={onClose} hitSlop={8}>
            <Ionicons name="close" size={16} color={colors.textFaint} />
          </Pressable>
        ) : null}
      </View>

      {steps.length === 0 ? (
        <Body faint style={{ fontSize: 11 }}>
          Place a call and each step will appear here, on this screen and on the dialer.
        </Body>
      ) : (
        <ScrollView style={{ maxHeight: 190 }} nestedScrollEnabled>
          {steps.map((entry, i) => (
            <View key={`${entry.at}-${i}`} style={s.row}>
              {/* The gap, not the wall clock: it is what shows the stall. */}
              <Body faint style={[s.delta, entry.delta > 1500 && { color: colors.warning }]}>
                +{entry.delta}ms
              </Body>
              <View style={{ flex: 1 }}>
                <Body style={{ fontSize: 11 }}>{entry.step}</Body>
                {entry.detail ? (
                  <Body faint style={{ fontSize: 10 }} numberOfLines={2}>
                    {JSON.stringify(entry.detail)}
                  </Body>
                ) : null}
              </View>
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  panel: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  row: { flexDirection: "row", gap: spacing.sm, paddingVertical: 3 },
  delta: { fontSize: 10, width: 58, textAlign: "right", ...type.tabular },
});
