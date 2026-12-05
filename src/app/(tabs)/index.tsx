import { Ionicons } from "@expo/vector-icons";
import { ensureCallerIdOrPrompt } from "@/lib/callerId/prompt";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Body,
  Button,
  EmptyState,
  GlowCard,
  Input,
  ProgressBar,
} from "@/components/ui";
import { hud } from "@/components/dialer/surfaces";
import { Pill } from "@/components/Pill";
import { ListScopePicker } from "@/components/home/ListScopePicker";
import { OutcomeBubbles, type BubbleData, type BubbleKey } from "@/components/home/OutcomeBubbles";
import { PhoneRegistrationModal } from "@/components/home/PhoneRegistrationModal";
import { isListLocked } from "@/lib/entitlements/freeTier";
import { showPaywall } from "@/lib/entitlements/useFreeTier";
import { useQuery } from "@/lib/use-query";
import { formatRelative, pluralize } from "@/lib/format";
import type { LeadBucket } from "@/lib/dialing/buckets";
import {
  createList,
  dashboardStats,
  listsWithStats,
  listOutcomeBreakdown,
  type ListWithStats,
} from "@/services/lists";
import { startOrResumeSession, moveToNextLead } from "@/services/sessions";
import { colors, spacing, type } from "@/theme";
import { posthog } from "@/lib/posthog";

/**
 * The list the bubbles describe. An explicit pick wins while that list still
 * exists. Otherwise it's the most recently updated list with leads left (lists
 * arrive newest first), or every list if none has any left.
 */
function resolveScope(picked: number | "all" | null, lists: ListWithStats[]): number | null {
  if (picked === "all") return null;
  if (picked !== null && lists.some((list) => list.id === picked)) return picked;
  return lists.find((list) => list.remaining > 0)?.id ?? null;
}

export default function ListsScreen() {
  const insets = useSafeAreaInsets();
  const [pickedScope, setPickedScope] = useState<number | "all" | null>(null);
  const [scopePickerOpen, setScopePickerOpen] = useState(false);
  const { data } = useQuery(() => {
    const lists = listsWithStats();
    const scopeId = resolveScope(pickedScope, lists);
    return {
      lists,
      stats: dashboardStats(),
      scopeId,
      outcomes: listOutcomeBreakdown(scopeId),
    };
  }, [pickedScope]);

  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  /**
   * The new-list form sits below the circles, which is exactly where the
   * keyboard opens. Once it's up, bring the Lead lists heading to the top so
   * the field and its button sit above the keyboard rather than behind it.
   */
  const scrollRef = useRef<ScrollViewInstance>(null);
  const listsTop = useRef(0);
  useEffect(() => {
    if (!creating) return;
    const sub = Keyboard.addListener("keyboardDidShow", () => {
      scrollRef.current?.scrollTo({ y: Math.max(0, listsTop.current - spacing.sm), animated: true });
    });
    return () => sub.remove();
  }, [creating]);

  const scopeList = data.lists.find((list) => list.id === data.scopeId) ?? null;
  // The circles, the line under them and the list cards all read these, so
  // "left to call" is the same number wherever it appears.
  const sum = (pick: (list: ListWithStats) => number) => data.lists.reduce((n, list) => n + pick(list), 0);
  const scopeTotals = scopeList ?? {
    name: "All lists",
    totalLeads: sum((l) => l.totalLeads),
    remaining: sum((l) => l.remaining),
    contacted: sum((l) => l.contacted),
    uncalled: sum((l) => l.uncalled),
  };
  const scopeDonePct =
    scopeTotals.totalLeads === 0 ? 0 : Math.round((scopeTotals.contacted / scopeTotals.totalLeads) * 100);

  /** Leads in the scoped list narrowed to one bubble; with every list in scope, pick one first. */
  function openLeads(query: { bucket: LeadBucket } | { filter: "called" }) {
    if (!scopeList) return setScopePickerOpen(true);
    router.push({ pathname: "/list/[id]", params: { id: String(scopeList.id), ...query } });
  }

  const heroSubtitle = !scopeList
    ? "Pick a list to dial"
    : scopeList.remaining === 0
      ? "List finished"
      : "Tap to start dialing";

  const { buckets } = data.outcomes;
  const bubble = (count: number, words: string, onPress?: () => void): BubbleData => ({
    count,
    onPress,
    accessibilityLabel: `${count} ${words}${onPress ? ", opens leads" : ""}`,
  });
  const bubbles: Record<BubbleKey, BubbleData> = {
    // Leads not called yet: each new lead called moves one from here to Completed.
    totalLeads: {
      count: scopeTotals.uncalled,
      onPress: !scopeList
        ? () => setScopePickerOpen(true)
        : scopeList.remaining > 0
          ? () => startDialing(scopeList.id)
          : undefined,
      accessibilityLabel:
        `${scopeTotals.uncalled} of ${scopeTotals.totalLeads} leads not called yet, ` +
        `${data.outcomes.totalCalls} calls recorded. ${heroSubtitle}`,
    },
    booked: bubble(buckets.booked, "leads booked", () => openLeads({ bucket: "booked" })),
    // With one list in view, its own follow-ups; across every list, the Follow-Ups tab.
    followUps: bubble(buckets.followUps, "leads waiting on a follow-up", () =>
      scopeList ? openLeads({ bucket: "followUps" }) : router.push("/follow-ups"),
    ),
    completed: bubble(scopeTotals.contacted, "leads called", () => openLeads({ filter: "called" })),
    noAnswer: bubble(buckets.noAnswer, "leads with no answer", () => openLeads({ bucket: "noAnswer" })),
    rejects: bubble(buckets.rejects, "leads not interested", () => openLeads({ bucket: "rejects" })),
    voicemail: bubble(buckets.voicemail, "leads at voicemail", () => openLeads({ bucket: "voicemail" })),
    dnc: bubble(buckets.dnc, "leads marked do not call", () => openLeads({ bucket: "dnc" })),
    // Moves with every call, outcome or not, so a session always shows up here.
    callsToday: bubble(data.outcomes.callsToday, "calls made today"),
  };

  function startDialing(listId: number) {
    // Before a session starts, not at its first call: nothing dials until the
    // caller ID is verified (or the server falls back to the shared number).
    if (!ensureCallerIdOrPrompt()) return;
    const session = startOrResumeSession(listId);
    // Pick a lead now, keeping the current one if it is still callable — this
    // is what makes leaving and returning resume rather than restart.
    moveToNextLead(session.id, false);
    posthog?.capture("dialing_session_started", {
      dialing_mode: session.dialingMode,
    });
    router.push(`/dial/${session.id}`);
  }

  function create() {
    const name = newName.trim();
    if (!name) return;
    const list = createList({ name });
    const locked = isListLocked(list.id);
    posthog?.capture("list_created", {
      is_locked: locked,
    });
    setNewName("");
    setCreating(false);
    Keyboard.dismiss();
    // Past the free plan's one list it is made, but locked: it waits greyed
    // out on this screen, and the paywall explains why.
    if (locked) showPaywall("list_limit");
    else router.push(`/list/${list.id}`);
  }

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        ref={scrollRef}
        // iOS: room for the keyboard, so the form can scroll clear of it.
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: insets.bottom + spacing.xxl }}
      >
      {data.lists.length > 0 ? (
        <>
          <Pressable
            onPress={() => setScopePickerOpen(true)}
            style={s.scopeRow}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`Showing ${scopeTotals.name}. Change list.`}
          >
            <Body muted style={{ fontSize: 14, fontWeight: "600", flexShrink: 1 }} numberOfLines={1}>
              {scopeTotals.name}
            </Body>
            <Ionicons name="chevron-down" size={16} color={colors.textMuted} />
          </Pressable>

          <OutcomeBubbles bubbles={bubbles} heroSubtitle={heroSubtitle} />

          <View style={s.scopeProgress}>
            <Body faint style={{ fontSize: 12, textAlign: "center" }}>
              {scopeTotals.uncalled.toLocaleString()} left to call · {pluralize(data.outcomes.totalCalls, "call")} made
            </Body>
            <ProgressBar value={scopeDonePct} style={{ alignSelf: "stretch", marginTop: spacing.xs }} />
          </View>

          <ListScopePicker
            visible={scopePickerOpen}
            lists={data.lists}
            selected={data.scopeId}
            onClose={() => setScopePickerOpen(false)}
            onSelect={(id) => {
              setPickedScope(id ?? "all");
              setScopePickerOpen(false);
            }}
          />
        </>
      ) : null}

      <View style={{ height: spacing.lg }} />

      <View style={s.sectionRow} onLayout={(e) => (listsTop.current = e.nativeEvent.layout.y)}>
        <Text style={s.sectionLabel} accessibilityRole="header">
          LEAD LISTS
        </Text>
        <View style={s.sectionActions}>
        <Pill
          label={creating ? "Cancel" : "New list"}
          icon={creating ? "close" : "add"}
          tone={creating ? "neutral" : "accent"}
          onPress={() => setCreating((v) => !v)}
          style={s.smallPill}
        />
        </View>
      </View>

      {creating ? (
        <GlowCard style={s.card} contentStyle={s.cardBody}>
          <Text style={s.fieldLabel}>NEW LIST NAME</Text>
          <Input
            value={newName}
            onChangeText={setNewName}
            placeholder="Monday Prospects"
            placeholderTextColor={colors.textFaint}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={create}
            style={s.input}
          />
          <Button
            label="Create list"
            icon="checkmark"
            variant="accent"
            glow
            onPress={create}
            disabled={!newName.trim()}
            fullWidth
            style={{ marginTop: spacing.md }}
          />
        </GlowCard>
      ) : null}

      {data.lists.length === 0 ? (
        <EmptyState
          size="lg"
          icon="people-outline"
          title="No lead lists yet"
          description="Import a CSV or XLSX spreadsheet of leads."
          action={
            <Button
              label="Import leads"
              icon="cloud-upload"
              variant="accent"
              size="pill"
              glow
              onPress={() => router.push("/import")}
            />
          }
        />
      ) : (
        data.lists.map((list) => {
          const finished = list.remaining === 0;
          // Greyed out and every control opens the paywall instead.
          const open = (go: () => void) => (list.locked ? () => showPaywall("list_limit") : go);
          return (
            <GlowCard
              key={list.id}
              onPress={open(() => router.push(`/list/${list.id}`))}
              style={[s.card, list.locked && s.lockedCard]}
              contentStyle={s.cardBody}
              accessibilityLabel={`${list.name}, ${pluralize(list.totalLeads, "lead")}, ${
                list.locked ? "locked, Pro only" : `${list.uncalled} left to call`
              }`}
              accessibilityHint={list.locked ? "Opens the upgrade screen" : "Opens the list"}
            >
              <View style={s.listHeader}>
                {list.locked ? <Ionicons name="lock-closed" size={14} color={colors.textFaint} /> : null}
                <Text style={[s.listName, list.locked && { color: colors.textFaint }]} numberOfLines={1}>
                  {list.name}
                </Text>
                <Text style={s.listCount}>{pluralize(list.totalLeads, "lead")}</Text>
              </View>

              {list.description ? (
                <Text style={s.muted} numberOfLines={1}>
                  {list.description}
                </Text>
              ) : null}

              <View style={s.progressRow}>
                <View style={s.track}>
                  <View style={[s.fill, { width: `${Math.min(100, Math.max(0, list.calledPct))}%` }]} />
                </View>
                <Text style={[s.pct, finished && { color: colors.success }]}>{list.calledPct}%</Text>
              </View>

              <Text style={s.meta}>
                {list.uncalled > 0 || finished
                  ? `${list.uncalled.toLocaleString()} left to call`
                  : `All called · ${list.remaining.toLocaleString()} to retry`}{" "}
                · {list.contacted.toLocaleString()} called · updated {formatRelative(list.updatedAt)}
              </Text>

              <View style={s.listActions}>
                {finished ? (
                  <Pill label="Finished" icon="checkmark-circle" disabled onPress={() => {}} style={[s.actionPill, { flex: 1 }]} />
                ) : list.locked ? (
                  <Pill
                    label="Unlock with Pro"
                    icon="lock-closed"
                    onPress={() => showPaywall("list_limit")}
                    style={[s.actionPill, { flex: 1 }]}
                  />
                ) : (
                  <Button
                    label="Start Dialing"
                    icon="call"
                    variant="accent"
                    glow
                    onPress={() => startDialing(list.id)}
                    style={{ flex: 1 }}
                  />
                )}
                <Pill label="Open" onPress={open(() => router.push(`/list/${list.id}`))} style={s.actionPill} />
              </View>
            </GlowCard>
          );
        })
      )}

      {data.stats.followUps > 0 ? (
        <Pressable
          onPress={() => router.push("/follow-ups")}
          style={({ pressed }) => [hud.quietCard, s.followRow, pressed && { opacity: 0.75 }]}
          accessibilityRole="button"
          accessibilityHint="Opens follow-ups"
        >
          <Ionicons name="calendar" size={18} color={colors.warning} />
          <Text style={s.followText}>{pluralize(data.stats.followUps, "follow-up")} scheduled</Text>
          <Ionicons name="chevron-forward" size={16} color={colors.hudMuted} />
        </Pressable>
      ) : null}
      </ScrollView>

      {/* First launch: asks for the user's number over this screen until one is saved. */}
      <PhoneRegistrationModal />
    </View>
  );
}

const s = StyleSheet.create({
  scopeRow: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    gap: spacing.xs,
    marginBottom: spacing.xl,
  },
  scopeProgress: { alignItems: "center", alignSelf: "center", width: "60%", marginTop: spacing.xl, marginBottom: spacing.lg },
  sectionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.md,
  },
  sectionLabel: { color: colors.sectionLabel, fontSize: 13, fontWeight: "800", letterSpacing: 2.5, marginLeft: 4 },
  smallPill: { height: 32, borderRadius: 16, paddingHorizontal: 12 },
  sectionActions: { flexDirection: "row", alignItems: "center", gap: spacing.sm },

  card: { marginBottom: spacing.md },
  lockedCard: { opacity: 0.45 },
  cardBody: { padding: 18 },
  fieldLabel: { color: colors.hudMuted, fontSize: 11, fontWeight: "700", letterSpacing: 2, marginBottom: 6 },
  input: { backgroundColor: colors.hudBackground, borderColor: colors.hudBorder, borderRadius: 14 },

  listHeader: { flexDirection: "row", alignItems: "baseline", gap: spacing.sm },
  listName: { flex: 1, color: colors.text, fontSize: 18, fontWeight: "700" },
  listCount: { color: colors.hudMuted, fontSize: 13, ...type.tabular },
  muted: { color: colors.hudMuted, fontSize: 13, marginTop: 2 },
  progressRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.md },
  track: { flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.hudTrack, overflow: "hidden" },
  fill: { height: 4, borderRadius: 2, backgroundColor: colors.bubbleAccent },
  pct: { color: colors.bubbleAccent, fontSize: 13, fontWeight: "700", minWidth: 36, textAlign: "right", ...type.tabular },
  meta: { color: colors.hudMuted, fontSize: 12, marginTop: spacing.sm },
  listActions: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.lg },
  actionPill: { height: 44, borderRadius: 22 },

  followRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.sm },
  followText: { flex: 1, color: colors.text, fontSize: 15 },
});
