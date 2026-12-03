import { Ionicons } from "@expo/vector-icons";
import { Pressable, SectionList, StyleSheet, Text, TextInput, View } from "react-native";
import type { RowStatus } from "@/lib/imports/analyze";
import type { ImportRowInput } from "@/lib/imports/types";
import { colors, spacing } from "@/theme";
import { Sheet, sheetStyles } from "./Sheet";

export type Problem = {
  /** Index into the screen's rows, so an edit lands on the right one. */
  index: number;
  row: ImportRowInput;
  status: Exclude<RowStatus, "valid">;
  message?: string;
};

export const GROUP_TITLES: Record<Problem["status"], string> = {
  invalid: "Bad numbers",
  suppressed: "On Do Not Call",
  duplicate: "Duplicates",
};

const GROUP_ORDER: Problem["status"][] = ["invalid", "suppressed", "duplicate"];

/**
 * Only the rows that won't import as they are, grouped by why. Each row can be
 * corrected in place, the same three fields the old preview offered, or left
 * out; a whole group can be left out at once.
 */
export function ReviewSheet({
  visible,
  problems,
  onEdit,
  onSkip,
  onClose,
}: {
  visible: boolean;
  problems: Problem[];
  onEdit: (index: number, field: keyof ImportRowInput, value: string) => void;
  onSkip: (indexes: number[]) => void;
  onClose: () => void;
}) {
  const sections = GROUP_ORDER.map((status) => ({
    status,
    data: problems.filter((p) => p.status === status),
  })).filter((section) => section.data.length > 0);

  return (
    <Sheet visible={visible} title="Review" onClose={onClose} tall>
      <SectionList
        sections={sections}
        keyExtractor={(p) => String(p.index)}
        keyboardShouldPersistTaps="handled"
        stickySectionHeadersEnabled={false}
        initialNumToRender={8}
        renderSectionHeader={({ section }) => (
          <View style={s.groupHeader}>
            <Text style={sheetStyles.caps}>
              {GROUP_TITLES[section.status].toUpperCase()} · {section.data.length.toLocaleString()}
            </Text>
            <Pressable
              onPress={() => onSkip(section.data.map((p) => p.index))}
              hitSlop={8}
              accessibilityRole="button"
            >
              <Text style={sheetStyles.link}>Skip all in this group</Text>
            </Pressable>
          </View>
        )}
        renderItem={({ item }) => (
          <View style={s.card}>
            <View style={s.cardTop}>
              <Text style={[sheetStyles.muted, { flex: 1 }]} numberOfLines={2}>
                {item.message ?? GROUP_TITLES[item.status]}
              </Text>
              <Pressable
                onPress={() => onSkip([item.index])}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Skip this row"
              >
                <Ionicons name="trash-outline" size={16} color={colors.hudMuted} />
              </Pressable>
            </View>
            <Field value={item.row.fullName} placeholder="Name" onChange={(v) => onEdit(item.index, "fullName", v)} />
            <Field
              value={item.row.phonePrimary}
              placeholder="Phone"
              keyboard="phone-pad"
              onChange={(v) => onEdit(item.index, "phonePrimary", v)}
            />
            <Field value={item.row.city} placeholder="City" onChange={(v) => onEdit(item.index, "city", v)} />
          </View>
        )}
        ListEmptyComponent={<Text style={sheetStyles.muted}>All rows look good.</Text>}
      />
    </Sheet>
  );
}

function Field({
  value,
  placeholder,
  keyboard,
  onChange,
}: {
  value: string;
  placeholder: string;
  keyboard?: "phone-pad";
  onChange: (value: string) => void;
}) {
  return (
    <TextInput
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={colors.hudMuted}
      keyboardType={keyboard}
      style={[sheetStyles.input, s.field]}
      accessibilityLabel={placeholder}
    />
  );
}

const s = StyleSheet.create({
  groupHeader: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", marginTop: spacing.sm },
  card: {
    borderWidth: 1,
    borderColor: colors.neonDim,
    borderRadius: 14,
    padding: 12,
    gap: 6,
    marginBottom: spacing.sm,
  },
  cardTop: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  field: { paddingVertical: 8, fontSize: 14 },
});
