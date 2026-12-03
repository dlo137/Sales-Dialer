import { Ionicons } from "@expo/vector-icons";
import { FlatList, Modal, Pressable, StyleSheet, View } from "react-native";
import { Body, Title } from "@/components/ui";
import { pluralize } from "@/lib/format";
import type { ListWithStats } from "@/services/lists";
import { colors, radius, spacing } from "@/theme";

/**
 * Which list the home screen's outcome bubbles describe.
 *
 * `null` means every list. A bottom sheet in the same style as the city
 * filter, so it reads as part of the same app.
 */

type Row = { id: number | null; name: string; detail: string };

export type ListScopePickerProps = {
  visible: boolean;
  lists: ListWithStats[];
  selected: number | null;
  onSelect: (listId: number | null) => void;
  onClose: () => void;
};

export function ListScopePicker({ visible, lists, selected, onSelect, onClose }: ListScopePickerProps) {
  const totalLeft = lists.reduce((sum, list) => sum + list.uncalled, 0);
  const rows: Row[] = [
    { id: null, name: "All lists", detail: `${pluralize(lists.length, "list")} · ${totalLeft.toLocaleString()} left to call` },
    ...lists.map((list) => ({
      id: list.id,
      name: list.name,
      detail: `${pluralize(list.totalLeads, "lead")} · ${list.uncalled.toLocaleString()} left to call`,
    })),
  ];

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={s.backdrop} onPress={onClose} accessibilityLabel="Close">
        {/* Swallow taps on the sheet itself so they don't close it. */}
        <Pressable style={s.sheet} onPress={() => {}}>
          <View style={s.headerRow}>
            <Title style={{ fontSize: 18 }}>Show results for</Title>
            <Pressable onPress={onClose} hitSlop={12} accessibilityLabel="Close">
              <Ionicons name="close" size={22} color={colors.textMuted} />
            </Pressable>
          </View>

          <FlatList
            data={rows}
            keyExtractor={(row) => (row.id === null ? "all" : String(row.id))}
            renderItem={({ item }) => {
              const on = item.id === selected;
              return (
                <Pressable
                  onPress={() => onSelect(item.id)}
                  style={s.row}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                >
                  <Ionicons
                    name={on ? "radio-button-on" : "radio-button-off"}
                    size={20}
                    color={on ? colors.primary : colors.textFaint}
                  />
                  <View style={{ flex: 1 }}>
                    <Body style={{ fontSize: 15 }} numberOfLines={1}>
                      {item.name}
                    </Body>
                    <Body faint style={{ fontSize: 12 }}>
                      {item.detail}
                    </Body>
                  </View>
                </Pressable>
              );
            }}
          />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: spacing.lg,
    maxHeight: "70%",
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.sm,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
});
