import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { LeadRow } from "@/services/leads";
import { colors, spacing } from "@/theme";
import { hud } from "./surfaces";

/** "MJ" from "Marcus Johnson"; "?" with no name to go on. */
function initials(name: string | null | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = words[0][0] ?? "";
  const last = words.length > 1 ? (words[words.length - 1][0] ?? "") : "";
  return (first + last).toUpperCase() || "?";
}

/** "Raleigh, NC", falling back to the phone number when there's no city. */
function place(lead: LeadRow): string {
  const city = lead.city?.trim();
  if (!city) return lead.phoneDisplay;
  const state = lead.state?.trim();
  return state ? `${city}, ${state}` : city;
}

/**
 * The next few leads in the queue. Tapping one puts it on screen without
 * calling, and only while no call is open (the screen says when, via canSteer).
 */
export function UpNextList({
  leads,
  canSteer,
  onPick,
}: {
  leads: LeadRow[];
  canSteer: boolean;
  onPick: (leadId: number) => void;
}) {
  return (
    <View style={s.wrap}>
      <Text style={s.title} accessibilityRole="header">
        Up next
      </Text>
      <View style={s.list}>
        {leads.map((lead) => {
          const name = lead.fullName || "Unnamed lead";
          const body = (
            <>
              <View style={s.avatar}>
                <Text style={s.initials}>{initials(lead.fullName)}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.name} numberOfLines={1}>
                  {name}
                </Text>
                <Text style={s.place} numberOfLines={1}>
                  {place(lead)}
                </Text>
              </View>
              <Ionicons name="call-outline" size={20} color={colors.bubbleAccent} />
            </>
          );

          return canSteer ? (
            <Pressable
              key={lead.id}
              onPress={() => onPick(lead.id)}
              style={({ pressed }) => [hud.quietCard, s.row, pressed && { opacity: 0.75 }]}
              accessibilityRole="button"
              accessibilityLabel={`${name}, ${place(lead)}`}
              accessibilityHint="Shows this lead. Does not call."
            >
              {body}
            </Pressable>
          ) : (
            <View key={lead.id} style={[hud.quietCard, s.row]} accessibilityLabel={`${name}, ${place(lead)}`}>
              {body}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const AVATAR = 40;

const s = StyleSheet.create({
  wrap: { marginHorizontal: spacing.lg, marginTop: spacing.xl },
  title: { color: colors.text, fontSize: 22, fontWeight: "700" },
  list: { gap: spacing.sm, marginTop: spacing.md },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  avatar: {
    width: AVATAR,
    height: AVATAR,
    borderRadius: AVATAR / 2,
    backgroundColor: colors.hudAvatar,
    alignItems: "center",
    justifyContent: "center",
  },
  initials: { color: colors.hudMuted, fontSize: 14, fontWeight: "600" },
  name: { color: colors.text, fontSize: 17 },
  place: { color: colors.hudMuted, fontSize: 14, marginTop: 1 },
});
