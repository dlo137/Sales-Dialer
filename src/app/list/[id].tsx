import { Ionicons } from "@expo/vector-icons";
import * as Sharing from "expo-sharing";
import { Directory, File, Paths } from "expo-file-system";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, FlatList, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  AttemptBadge,
  PriorityBadge,
  Badge,
  Body,
  Button,
  Divider,
  EmptyState,
  Input,
  ProgressBar,
  StatusBadge,
  TemperatureDot,
} from "@/components/ui";
import { CityFilterModal } from "@/components/CityFilterModal";
import { formatRelative, pluralize } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import type { PriorityTier } from "@/lib/dialing/priority";
import { parseCoworkerNotes } from "@/lib/imports/coworkers";
import { citiesForList, queryLeads, type LeadRow } from "@/services/leads";
import { deleteList, duplicateList, getListWithStats, updateList } from "@/services/lists";
import { exportCallHistoryCsv, exportFilename, exportListToCsv } from "@/services/export";
import { moveToNextLead, startOrResumeSession } from "@/services/sessions";
import { getSettings } from "@/services/settings";
import { DEFAULT_LEAD_QUERY, FILTER_LABELS, LEAD_FILTERS, type LeadFilter } from "@/services/types";
import { colors, priorityColor, radius, spacing, type } from "@/theme";

/**
 * Rows the estimate puts first, tinted in their tier's colour: green for the
 * best chance of a pickup, blue for the next. Only these two, so a coloured
 * row always means "call this one soon" rather than just "has a tier".
 */
const ROW_TINT: Partial<Record<PriorityTier, { bg: string; edge: string }>> = {
  highest: { bg: priorityColor.highest.bg, edge: priorityColor.highest.fg },
  high: { bg: priorityColor.high.bg, edge: priorityColor.high.fg },
};

/**
 * Every note on a lead, on one line.
 *
 * The sheet's comment first, then each colleague's, tagged with their
 * initials. Shown whether or not this app knows what any of it means: a note
 * it cannot read is the one a person most needs to read themselves.
 */
function noteLine(lead: LeadRow): string {
  const parts: string[] = [];
  if (lead.notes?.trim()) parts.push(lead.notes.trim());

  const coworker = parseCoworkerNotes(lead.coworkerNotes);
  for (const who of Object.keys(coworker).sort()) parts.push(`${who}: ${coworker[who]}`);

  return parts.join(" · ");
}

export default function ListScreen() {
  const { id: raw } = useLocalSearchParams<{ id: string }>();
  const listId = Number(raw);
  const insets = useSafeAreaInsets();

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<LeadFilter>("all");
  const [page, setPage] = useState(1);
  /** Cities being shown. Empty means all of them. */
  const [cities, setCities] = useState<string[]>([]);
  const [cityPickerOpen, setCityPickerOpen] = useState(false);

  const { data, refresh } = useQuery(
    () => ({
      list: getListWithStats(listId),
      settings: getSettings(),
      cityOptions: citiesForList(listId),
      page: queryLeads(listId, {
        ...DEFAULT_LEAD_QUERY,
        search,
        filter,
        cities,
        page,
        pageSize: 50,
      }),
    }),
    [listId, search, filter, cities, page],
  );

  const { list, settings, page: leadPage, cityOptions } = data;

  if (!list) {
    return (
      <EmptyState
        icon="alert-circle-outline"
        title="List not found"
        action={<Button label="Go back" onPress={() => router.back()} />}
      />
    );
  }

  function startDialing() {
    const session = startOrResumeSession(listId, undefined, cities);
    moveToNextLead(session.id, false);
    router.push(`/dial/${session.id}`);
  }

  async function exportCsv(kind: "leads" | "calls" = "leads") {
    try {
      const csv = kind === "calls" ? exportCallHistoryCsv(listId) : exportListToCsv(listId);
      const dir = new Directory(Paths.cache, "exports");
      if (!dir.exists) dir.create({ intermediates: true });

      const file = new File(dir, exportFilename(list!.name, kind));
      if (file.exists) file.delete();
      file.create();
      file.write(csv);

      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, { mimeType: "text/csv", UTI: "public.comma-separated-values-text" });
      } else {
        Alert.alert("Exported", `Saved to ${file.uri}`);
      }
    } catch (error) {
      Alert.alert("Export failed", error instanceof Error ? error.message : "Could not write the file.");
    }
  }

  function showActions() {
    Alert.alert(list!.name, undefined, [
      {
        text: "Rename",
        onPress: () =>
          Alert.prompt?.("Rename list", undefined, (text) => {
            if (text?.trim()) {
              updateList(listId, { name: text.trim() });
              refresh();
            }
          }, undefined, list!.name),
      },
      {
        text: "Duplicate",
        onPress: () => {
          const copy = duplicateList(listId);
          if (copy) router.replace(`/list/${copy.id}`);
        },
      },
      {
        text: list!.isArchived ? "Restore" : "Archive",
        onPress: () => {
          updateList(listId, { isArchived: !list!.isArchived });
          refresh();
        },
      },
      { text: "Export CSV", onPress: () => void exportCsv() },
      { text: "Export call history", onPress: () => void exportCsv("calls") },
      {
        text: "Delete list",
        style: "destructive",
        onPress: () =>
          Alert.alert(
            `Delete "${list!.name}"?`,
            `This permanently removes ${pluralize(list!.totalLeads, "lead")} and all their call history. Do Not Call numbers stay blocked.`,
            [
              { text: "Cancel", style: "cancel" },
              {
                text: "Delete",
                style: "destructive",
                onPress: () => {
                  deleteList(listId);
                  router.back();
                },
              },
            ],
          ),
      },
      { text: "Close", style: "cancel" },
    ]);
  }

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title: list.name,
          headerRight: () => (
            <Pressable onPress={showActions} hitSlop={12}>
              <Ionicons name="ellipsis-horizontal" size={20} color={colors.text} />
            </Pressable>
          ),
        }}
      />

      {/* Progress + primary action */}
      <View style={s.header}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
          <Badge label={pluralize(list.totalLeads, "lead")} />
          <Badge
            label={`${list.remaining} remaining`}
            fg={list.remaining ? colors.primary : colors.success}
            bg={list.remaining ? colors.primarySoft : colors.successSoft}
          />
          <Body faint style={{ fontSize: 12, marginLeft: "auto" }}>
            {list.completionPct}%
          </Body>
        </View>
        <ProgressBar value={list.completionPct} style={{ marginTop: spacing.sm }} />

        {/* City filter
          *
          * Sits above Start Dialing because it changes what dialing will do:
          * the chosen cities are saved onto the session, so the queue works
          * through exactly the subset shown here.
          */}
        {cityOptions.length > 1 ? (
          <Pressable onPress={() => setCityPickerOpen(true)} style={s.cityButton}>
            <Ionicons name="location-outline" size={16} color={colors.primary} />
            <Body style={{ flex: 1, fontSize: 14, fontWeight: "600" }} numberOfLines={1}>
              {cities.length === 0
                ? `All cities (${cityOptions.length.toLocaleString()})`
                : cities.length === 1
                  ? (cities[0] || "No city")
                  : `${cities.length.toLocaleString()} cities`}
            </Body>
            {cities.length > 0 ? (
              <Pressable
                onPress={() => {
                  setCities([]);
                  setPage(1);
                }}
                hitSlop={10}
              >
                <Ionicons name="close-circle" size={18} color={colors.textFaint} />
              </Pressable>
            ) : null}
            <Ionicons name="chevron-down" size={16} color={colors.textFaint} />
          </Pressable>
        ) : null}

        <Button
          label={list.remaining === 0 ? "List finished" : "Start Dialing"}
          icon={list.remaining === 0 ? "checkmark-circle" : "call"}
          onPress={startDialing}
          disabled={list.remaining === 0}
          fullWidth
          style={{ marginTop: spacing.md }}
        />
      </View>

      <CityFilterModal
        visible={cityPickerOpen}
        cities={cityOptions}
        selected={cities}
        onCancel={() => setCityPickerOpen(false)}
        onApply={(next) => {
          // Selecting every city is the same as selecting none of them.
          setCities(next.length === cityOptions.length ? [] : next);
          setPage(1);
          setCityPickerOpen(false);
        }}
      />

      {/* Search + filters */}
      <View style={s.controls}>
        <Input
          value={search}
          onChangeText={(v) => {
            setSearch(v);
            setPage(1);
          }}
          placeholder="Search name, phone, company, email"
          autoCorrect={false}
        />
        <FlatList
          horizontal
          showsHorizontalScrollIndicator={false}
          data={LEAD_FILTERS}
          keyExtractor={(f) => f}
          contentContainerStyle={{ gap: spacing.sm, paddingVertical: spacing.sm }}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => {
                setFilter(item);
                setPage(1);
              }}
              style={[s.filterChip, filter === item && { backgroundColor: colors.primary, borderColor: "transparent" }]}
            >
              <Body
                style={{
                  fontSize: 12,
                  fontWeight: "600",
                  color: filter === item ? colors.onPrimary : colors.textMuted,
                }}
              >
                {FILTER_LABELS[item]}
              </Body>
            </Pressable>
          )}
        />
      </View>

      <Divider />

      {/* Leads */}
      <FlatList
        data={leadPage.rows}
        keyExtractor={(lead) => String(lead.id)}
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}
        ItemSeparatorComponent={() => <Divider />}
        ListEmptyComponent={
          <EmptyState
            icon="search-outline"
            title={search || filter !== "all" ? "No matching leads" : "No leads yet"}
            description={
              search || filter !== "all"
                ? "Try a different search or filter."
                : "Import a spreadsheet or photograph a lead sheet."
            }
            action={
              search || filter !== "all" ? undefined : (
                <Button label="Import leads" icon="cloud-upload" onPress={() => router.push("/import")} />
              )
            }
          />
        }
        ListFooterComponent={
          leadPage.totalPages > 1 ? (
            <View style={s.pager}>
              <Button
                label="Previous"
                variant="outline"
                size="sm"
                disabled={leadPage.page <= 1}
                onPress={() => setPage((p) => Math.max(1, p - 1))}
              />
              <Body faint style={{ fontSize: 12, ...type.tabular }}>
                Page {leadPage.page} of {leadPage.totalPages}
              </Body>
              <Button
                label="Next"
                variant="outline"
                size="sm"
                disabled={leadPage.page >= leadPage.totalPages}
                onPress={() => setPage((p) => p + 1)}
              />
            </View>
          ) : null
        }
        renderItem={({ item: lead }) => {
          const notes = noteLine(lead);
          const tint = ROW_TINT[lead.priority.tier];

          return (
          <Pressable
            onPress={() => router.push(`/lead/${lead.id}`)}
            style={({ pressed }) => [
              s.leadRow,
              tint && { backgroundColor: tint.bg, borderLeftColor: tint.edge },
              pressed && { backgroundColor: colors.surfaceMuted },
            ]}
          >
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <TemperatureDot temperature={lead.temperature} />
                <Body style={{ fontWeight: "600", flexShrink: 1 }} numberOfLines={1}>
                  {lead.fullName || "Unnamed lead"}
                </Body>
              </View>
              <Body faint style={{ fontSize: 12, marginTop: 2, ...type.tabular }} numberOfLines={1}>
                {lead.phoneDisplay || "No valid number"}
                {lead.company ? ` · ${lead.company}` : ""}
              </Body>
              {lead.lastCallAt ? (
                <Body faint style={{ fontSize: 11, marginTop: 1 }}>
                  Last call {formatRelative(lead.lastCallAt)}
                </Body>
              ) : null}
              {/* What was written on the lead, as written. The priority badge
                * beside it is this app's reading of the same words; the words
                * themselves are what a person scanning the list needs. */}
              {notes ? (
                <Body faint style={{ fontSize: 11, marginTop: 1 }} numberOfLines={1}>
                  {notes}
                </Body>
              ) : null}
            </View>

            <View style={{ alignItems: "flex-end", gap: 4 }}>
              <StatusBadge status={lead.status} isDnc={lead.isDnc} />
              <PriorityBadge priority={lead.priority} />
              <AttemptBadge count={lead.attemptCount} max={settings.maxAttempts} />
            </View>
          </Pressable>
          );
        }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  header: {
    padding: spacing.lg,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  controls: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  cityButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
  filterChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
  leadRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    // On every row, transparent unless tinted, so a tinted row's text lines
    // up with its neighbours'.
    borderLeftWidth: 3,
    borderLeftColor: "transparent",
  },
  pager: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: spacing.lg,
  },
});
