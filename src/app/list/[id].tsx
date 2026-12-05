import { Ionicons } from "@expo/vector-icons";
import { ensureCallerIdOrPrompt } from "@/lib/callerId/prompt";
import * as Sharing from "expo-sharing";
import { Directory, File, Paths } from "expo-file-system";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { hud } from "@/components/dialer/surfaces";
import { Pill } from "@/components/Pill";
import {
  AttemptBadge,
  Button,
  EmptyState,
  GlowCard,
  Input,
  PriorityBadge,
  StatusBadge,
  TemperatureDot,
} from "@/components/ui";
import { CityFilterModal } from "@/components/CityFilterModal";
import { track, trackError } from "@/lib/analytics";
import { formatRelative, pluralize } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import type { PriorityTier } from "@/lib/dialing/priority";
import { parseCoworkerNotes } from "@/lib/imports/coworkers";
import { citiesForList, queryLeads, type LeadRow } from "@/services/leads";
import { showPaywall } from "@/lib/entitlements/useFreeTier";
import { deleteList, duplicateList, getListWithStats, updateList } from "@/services/lists";
import { exportCallHistoryCsv, exportFilename, exportListToCsv } from "@/services/export";
import { moveToNextLead, startOrResumeSession } from "@/services/sessions";
import { getSettings } from "@/services/settings";
import { BUCKET_LABELS, isLeadBucket, type LeadBucket } from "@/lib/dialing/buckets";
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
  const params = useLocalSearchParams<{ id: string; bucket?: string; filter?: string }>();
  const listId = Number(params.id);
  const insets = useSafeAreaInsets();

  const [search, setSearch] = useState("");
  // Both can arrive from the home screen's outcome bubbles.
  const [filter, setFilter] = useState<LeadFilter>(() =>
    (LEAD_FILTERS as readonly string[]).includes(params.filter ?? "") ? (params.filter as LeadFilter) : "all",
  );
  const [bucket, setBucket] = useState<LeadBucket | null>(() => (isLeadBucket(params.bucket) ? params.bucket : null));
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
        bucket,
        cities,
        page,
        pageSize: 50,
      }),
    }),
    [listId, search, filter, bucket, cities, page],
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

  // Past the free plan's one list: kept, but nothing in it can be used until
  // Pro. Deleting it is still allowed, so it can make way.
  if (list.locked) {
    return (
      <EmptyState
        icon="lock-closed-outline"
        title={`${list.name} is locked`}
        description="The free plan includes 1 lead list. Upgrade to Pro to use this one."
        action={
          <View style={{ gap: spacing.sm, alignItems: "center" }}>
            <Button label="Unlock with Pro" icon="sparkles" onPress={() => showPaywall("list_limit")} />
            <Button
              label="Delete list"
              variant="ghost"
              onPress={() =>
                Alert.alert("Delete this list?", "Its leads are deleted with it.", [
                  { text: "Cancel", style: "cancel" },
                  {
                    text: "Delete",
                    style: "destructive",
                    onPress: () => {
                      deleteList(listId);
                      router.back();
                    },
                  },
                ])
              }
            />
          </View>
        }
      />
    );
  }

  function startDialing() {
    // Nothing dials until the caller ID is verified; ask before the session starts.
    if (!ensureCallerIdOrPrompt()) return;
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
      await file.write(csv);

      track("list_exported", { kind });

      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, { mimeType: "text/csv", UTI: "public.comma-separated-values-text" });
      } else {
        Alert.alert("Exported", `Saved to ${file.uri}`);
      }
    } catch (error) {
      trackError(error, { where: "list_export", kind });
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
          if (!copy) return;
          if (copy.ok) router.replace(`/list/${copy.list.id}`);
          else showPaywall("list_limit");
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

  const filtered = Boolean(search) || filter !== "all";

  return (
    <View style={{ flex: 1, backgroundColor: colors.hudBackground }}>
      <Stack.Screen
        options={{
          title: list.name,
          headerStyle: { backgroundColor: colors.hudBackground },
          contentStyle: { backgroundColor: colors.hudBackground },
          headerRight: () => (
            <Pressable onPress={showActions} hitSlop={12} accessibilityRole="button" accessibilityLabel="List actions">
              <Ionicons name="ellipsis-horizontal" size={20} color={colors.text} />
            </Pressable>
          ),
        }}
      />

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

      {/* Leads, with the progress card, search and filters scrolling above them */}
      <FlatList
        data={leadPage.rows}
        keyExtractor={(lead) => String(lead.id)}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}
        ItemSeparatorComponent={() => <View style={{ height: spacing.sm }} />}
        ListHeaderComponent={
          <>
            {/* Progress + primary action */}
            <GlowCard radius={22} style={s.hero} contentStyle={{ padding: 18 }}>
              <View style={s.heroTop}>
                <View style={{ flex: 1 }}>
                  <Text style={s.heroNumber}>{list.uncalled.toLocaleString()}</Text>
                  <Text style={s.heroCaption}>
                    {list.remaining === 0
                      ? "all done"
                      : list.uncalled === 0
                        ? `all called · ${list.remaining.toLocaleString()} to retry`
                        : "left to call"}{" "}
                    · {pluralize(list.totalLeads, "lead")}
                  </Text>
                </View>
                <Text style={[s.heroPct, list.remaining === 0 && { color: colors.success }]}>
                  {list.calledPct}%
                </Text>
              </View>

              <View
                style={s.track}
                accessible
                accessibilityRole="progressbar"
                accessibilityValue={{ min: 0, max: 100, now: list.calledPct }}
              >
                <View style={[s.fill, { width: `${Math.min(100, Math.max(0, list.calledPct))}%` }]} />
              </View>

              {/* City filter
                *
                * Sits above Start Dialing because it changes what dialing will do:
                * the chosen cities are saved onto the session, so the queue works
                * through exactly the subset shown here.
                */}
              {cityOptions.length > 1 ? (
                <Pressable
                  onPress={() => setCityPickerOpen(true)}
                  style={({ pressed }) => [s.cityButton, pressed && { opacity: 0.75 }]}
                  accessibilityRole="button"
                  accessibilityLabel="Choose cities"
                >
                  <Ionicons name="location-outline" size={16} color={colors.bubbleAccent} />
                  <Text style={s.cityText} numberOfLines={1}>
                    {cities.length === 0
                      ? `All cities (${cityOptions.length.toLocaleString()})`
                      : cities.length === 1
                        ? (cities[0] || "No city")
                        : `${cities.length.toLocaleString()} cities`}
                  </Text>
                  {cities.length > 0 ? (
                    <Pressable
                      onPress={() => {
                        setCities([]);
                        setPage(1);
                      }}
                      hitSlop={10}
                      accessibilityRole="button"
                      accessibilityLabel="Show all cities"
                    >
                      <Ionicons name="close-circle" size={18} color={colors.hudMuted} />
                    </Pressable>
                  ) : null}
                  <Ionicons name="chevron-down" size={16} color={colors.hudMuted} />
                </Pressable>
              ) : null}

              <Button
                label={list.remaining === 0 ? "List finished" : "Start Dialing"}
                icon={list.remaining === 0 ? "checkmark-circle" : "call"}
                variant="accent"
                size="pill"
                glow
                onPress={startDialing}
                disabled={list.remaining === 0}
                fullWidth
                style={{ marginTop: spacing.lg }}
              />
            </GlowCard>

            {/* Search + filters */}
            <View style={s.controls}>
              <View style={s.searchWrap}>
                <Ionicons name="search" size={16} color={colors.hudMuted} style={s.searchIcon} />
                <Input
                  value={search}
                  onChangeText={(v) => {
                    setSearch(v);
                    setPage(1);
                  }}
                  placeholder="Search name, phone, company, email"
                  placeholderTextColor={colors.textFaint}
                  autoCorrect={false}
                  style={s.search}
                />
              </View>

              {bucket ? (
                <Pressable
                  onPress={() => {
                    setBucket(null);
                    setPage(1);
                  }}
                  style={[s.chip, s.chipActive, s.outcomeChip]}
                  accessibilityRole="button"
                  accessibilityLabel={`Showing ${BUCKET_LABELS[bucket]} leads only. Tap to clear.`}
                >
                  <Text style={[s.chipText, { color: colors.bubbleAccent }]}>Showing: {BUCKET_LABELS[bucket]}</Text>
                  <Ionicons name="close-circle" size={14} color={colors.bubbleAccent} />
                </Pressable>
              ) : null}

              <FlatList
                horizontal
                showsHorizontalScrollIndicator={false}
                data={LEAD_FILTERS}
                keyExtractor={(f) => f}
                contentContainerStyle={{ gap: spacing.sm, paddingVertical: spacing.md }}
                renderItem={({ item }) => {
                  const active = filter === item;
                  return (
                    <Pressable
                      onPress={() => {
                        setFilter(item);
                        setPage(1);
                      }}
                      style={[s.chip, active && s.chipActive]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                    >
                      <Text style={[s.chipText, active && { color: colors.bubbleAccent }]}>{FILTER_LABELS[item]}</Text>
                    </Pressable>
                  );
                }}
              />

              <Text style={s.count}>
                {pluralize(leadPage.total, filtered || bucket ? "match" : "lead", filtered || bucket ? "matches" : "leads")}
              </Text>
            </View>
          </>
        }
        ListEmptyComponent={
          <EmptyState
            icon="search-outline"
            title={filtered ? "No matching leads" : "No leads yet"}
            description={filtered ? "Try a different search or filter." : "Import a spreadsheet of leads."}
            action={
              filtered ? undefined : (
                <Button label="Import leads" icon="cloud-upload" variant="accent" size="pill" glow onPress={() => router.push("/import")} />
              )
            }
          />
        }
        ListFooterComponent={
          leadPage.totalPages > 1 ? (
            <View style={s.pager}>
              <Pill
                label="Previous"
                icon="chevron-back"
                disabled={leadPage.page <= 1}
                onPress={() => setPage((p) => Math.max(1, p - 1))}
              />
              <Text style={s.pageText}>
                Page {leadPage.page} of {leadPage.totalPages}
              </Text>
              <Pill
                label="Next"
                disabled={leadPage.page >= leadPage.totalPages}
                onPress={() => setPage((p) => p + 1)}
              />
            </View>
          ) : undefined
        }
        renderItem={({ item: lead }) => {
          const notes = noteLine(lead);
          const tint = ROW_TINT[lead.priority.tier];

          return (
            <Pressable
              onPress={() => router.push(`/lead/${lead.id}`)}
              style={({ pressed }) => [
                hud.quietCard,
                s.leadRow,
                tint && { borderLeftColor: tint.edge },
                pressed && { opacity: 0.75 },
              ]}
              accessibilityRole="button"
              accessibilityLabel={lead.fullName || "Unnamed lead"}
            >
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <TemperatureDot temperature={lead.temperature} />
                  <Text style={s.leadName} numberOfLines={1}>
                    {lead.fullName || "Unnamed lead"}
                  </Text>
                </View>
                <Text style={s.leadPhone} numberOfLines={1}>
                  {lead.phoneDisplay || "No valid number"}
                  {lead.company ? ` · ${lead.company}` : ""}
                </Text>
                {lead.lastCallAt ? <Text style={s.leadMeta}>Last call {formatRelative(lead.lastCallAt)}</Text> : null}
                {/* What was written on the lead, as written. The priority badge
                  * beside it is this app's reading of the same words; the words
                  * themselves are what a person scanning the list needs. */}
                {notes ? (
                  <Text style={s.leadMeta} numberOfLines={1}>
                    {notes}
                  </Text>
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
  hero: { marginHorizontal: spacing.lg, marginTop: spacing.lg },
  heroTop: { flexDirection: "row", alignItems: "flex-end", gap: spacing.md },
  heroNumber: { color: colors.text, fontSize: 40, fontWeight: "900", lineHeight: 44, ...type.tabular },
  heroCaption: { color: colors.hudMuted, fontSize: 14, marginTop: 2 },
  heroPct: { color: colors.bubbleAccent, fontSize: 22, fontWeight: "800", ...type.tabular },
  track: { height: 4, borderRadius: 2, backgroundColor: colors.hudTrack, marginTop: spacing.md, overflow: "hidden" },
  fill: { height: 4, borderRadius: 2, backgroundColor: colors.bubbleAccent },

  cityButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: spacing.lg,
    paddingHorizontal: 14,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.hudBorder,
    backgroundColor: colors.hudBackground,
  },
  cityText: { flex: 1, color: colors.text, fontSize: 14, fontWeight: "600" },

  controls: { paddingHorizontal: spacing.lg, paddingTop: spacing.lg },
  searchWrap: { justifyContent: "center" },
  searchIcon: { position: "absolute", left: 14, zIndex: 1 },
  search: {
    paddingLeft: 38,
    backgroundColor: colors.hudCard,
    borderColor: colors.hudBorder,
    borderRadius: 22,
  },

  chip: {
    height: 32,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.hudBorder,
  },
  chipActive: { borderColor: colors.accentRing, backgroundColor: colors.keyGhostFill },
  chipText: { color: colors.hudMuted, fontSize: 13, fontWeight: "600" },
  outcomeChip: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: spacing.xs, marginTop: spacing.md },
  count: { ...hud.capsLabel, fontSize: 11, marginBottom: spacing.sm },

  leadRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    marginHorizontal: spacing.lg,
    // On every row, the same width as the tinted edge, so text lines up.
    borderLeftWidth: 3,
    borderLeftColor: colors.hudBorder,
  },
  leadName: { flexShrink: 1, color: colors.text, fontSize: 16, fontWeight: "600" },
  leadPhone: { color: colors.hudMuted, fontSize: 13, marginTop: 3, ...type.tabular },
  leadMeta: { color: colors.textFaint, fontSize: 12, marginTop: 2 },

  pager: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: spacing.lg,
  },
  pageText: { color: colors.hudMuted, fontSize: 13, ...type.tabular },
});
