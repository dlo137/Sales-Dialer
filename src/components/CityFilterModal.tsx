import { Ionicons } from "@expo/vector-icons";
import { useEffect, useMemo, useState } from "react";
import { FlatList, Modal, Pressable, StyleSheet, View } from "react-native";
import { Body, Button, Input, Title } from "@/components/ui";
import { colors, radius, spacing } from "@/theme";

/**
 * Choosing which cities of a list to work with.
 *
 * An imported regional list runs to hundreds of cities, so this is a searchable
 * checklist rather than a row of chips: the search box reaches any city, and
 * the count beside each keeps the big ones obvious. Nothing is applied until
 * Done, so a half-made selection never disturbs the list underneath.
 */

export type CityFilterModalProps = {
  visible: boolean;
  /** Every city in the list, with its lead count. */
  cities: { city: string; count: number }[];
  /** Currently applied selection; empty means every city. */
  selected: string[];
  onCancel: () => void;
  /** Receives the chosen cities, or [] meaning "all". */
  onApply: (cities: string[]) => void;
};

export function CityFilterModal({
  visible,
  cities,
  selected,
  onCancel,
  onApply,
}: CityFilterModalProps) {
  const [draft, setDraft] = useState<Set<string>>(new Set(selected));
  const [search, setSearch] = useState("");

  // Reopening starts from what is actually applied, not from an abandoned edit.
  useEffect(() => {
    if (visible) {
      setDraft(new Set(selected));
      setSearch("");
    }
  }, [visible, selected]);

  const matches = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return cities;
    return cities.filter(({ city }) => (city || "no city").toLowerCase().includes(term));
  }, [cities, search]);

  const leadsSelected = useMemo(() => {
    if (draft.size === 0) return cities.reduce((sum, entry) => sum + entry.count, 0);
    return cities.reduce((sum, entry) => (draft.has(entry.city) ? sum + entry.count : sum), 0);
  }, [cities, draft]);

  function toggle(city: string) {
    setDraft((current) => {
      const next = new Set(current);
      if (next.has(city)) next.delete(city);
      else next.add(city);
      return next;
    });
  }

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onCancel}>
      <View style={s.backdrop}>
        <View style={s.sheet}>
          <View style={s.headerRow}>
            <Title style={{ fontSize: 18 }}>Cities</Title>
            <Pressable onPress={onCancel} hitSlop={12}>
              <Ionicons name="close" size={22} color={colors.textMuted} />
            </Pressable>
          </View>

          <Body muted style={{ fontSize: 13 }}>
            {draft.size === 0
              ? `All ${cities.length.toLocaleString()} cities · ${leadsSelected.toLocaleString()} leads`
              : `${draft.size.toLocaleString()} of ${cities.length.toLocaleString()} cities · ${leadsSelected.toLocaleString()} leads`}
          </Body>

          <View style={s.actionsRow}>
            <Pressable onPress={() => setDraft(new Set())} hitSlop={8}>
              <Body style={s.action}>Select all</Body>
            </Pressable>
            <Pressable onPress={() => setDraft(new Set(cities.map((entry) => entry.city)))} hitSlop={8}>
              <Body style={s.action}>Every city individually</Body>
            </Pressable>
          </View>

          <Input
            value={search}
            onChangeText={setSearch}
            placeholder="Search cities"
            autoCorrect={false}
            autoCapitalize="words"
            style={{ marginTop: spacing.sm }}
          />

          <FlatList
            data={matches}
            keyExtractor={(entry) => entry.city || "__no_city__"}
            style={{ marginTop: spacing.sm }}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={
              <Body faint style={{ fontSize: 13, paddingVertical: spacing.lg, textAlign: "center" }}>
                No city matches that search.
              </Body>
            }
            renderItem={({ item }) => {
              // An empty draft means "all", so every row reads as selected.
              const on = draft.size === 0 || draft.has(item.city);
              return (
                <Pressable onPress={() => toggle(item.city)} style={s.row}>
                  <Ionicons
                    name={on ? "checkbox" : "square-outline"}
                    size={20}
                    color={on ? colors.primary : colors.textFaint}
                  />
                  <Body style={{ flex: 1, fontSize: 15 }} numberOfLines={1}>
                    {item.city || "No city"}
                  </Body>
                  <Body faint style={{ fontSize: 13 }}>
                    {item.count.toLocaleString()}
                  </Body>
                </Pressable>
              );
            }}
          />

          <Button
            label={draft.size === 0 ? "Show all cities" : `Show ${leadsSelected.toLocaleString()} leads`}
            icon="checkmark"
            onPress={() => onApply([...draft])}
            fullWidth
            size="lg"
            style={{ marginTop: spacing.md }}
          />
        </View>
      </View>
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
    maxHeight: "85%",
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.xs,
  },
  actionsRow: { flexDirection: "row", gap: spacing.lg, marginTop: spacing.sm },
  action: { fontSize: 13, fontWeight: "600", color: colors.primary },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
});
