import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  AttemptBadge,
  Badge,
  Body,
  Button,
  Card,
  EmptyState,
  Input,
  Label,
  ProgressBar,
  SectionHeader,
  Stat,
  Title,
} from "@/components/ui";
import { QuickDial, quickDialFab } from "@/components/QuickDial";
import { useQuery } from "@/lib/use-query";
import { formatRelative, pluralize } from "@/lib/format";
import { createList, dashboardStats, listsWithStats } from "@/services/lists";
import { startOrResumeSession, moveToNextLead } from "@/services/sessions";
import { colors, radius, spacing } from "@/theme";

export default function ListsScreen() {
  const insets = useSafeAreaInsets();
  const [quickDialOpen, setQuickDialOpen] = useState(false);
  const { data } = useQuery(() => ({
    lists: listsWithStats(),
    stats: dashboardStats(),
  }));

  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  function startDialing(listId: number) {
    const session = startOrResumeSession(listId);
    // Pick a lead now, keeping the current one if it is still callable — this
    // is what makes leaving and returning resume rather than restart.
    moveToNextLead(session.id, false);
    router.push(`/dial/${session.id}`);
  }

  function create() {
    const name = newName.trim();
    if (!name) return;
    const list = createList({ name });
    setNewName("");
    setCreating(false);
    router.push(`/list/${list.id}`);
  }

  return (
    // The scroll view is wrapped so the dial button can sit in the body's
    // corner rather than scrolling away with the content.
    <View style={{ flex: 1 }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: insets.bottom + spacing.xxl + 72 }}
      >
        {quickDialOpen ? <QuickDial onClose={() => setQuickDialOpen(false)} /> : null}

      <View style={s.statRow}>
        <Stat label="Calls today" value={data.stats.callsToday} tone="primary" />
        <Stat label="Reached" value={data.stats.reachedToday} tone={data.stats.reachedToday ? "success" : undefined} />
        <Stat label="Remaining" value={data.stats.remaining} />
      </View>

      <View style={{ height: spacing.lg }} />

      <SectionHeader
        right={
          <Pressable onPress={() => setCreating((v) => !v)} hitSlop={10}>
            <Ionicons name={creating ? "close" : "add"} size={22} color={colors.primary} />
          </Pressable>
        }
      >
        Lead lists
      </SectionHeader>

      {creating ? (
        <Card style={{ padding: spacing.md, marginBottom: spacing.md }}>
          <Label>New list name</Label>
          <Input
            value={newName}
            onChangeText={setNewName}
            placeholder="Monday Prospects"
            autoFocus
            returnKeyType="done"
            onSubmitEditing={create}
            style={{ marginTop: spacing.xs }}
          />
          <Button label="Create list" onPress={create} disabled={!newName.trim()} style={{ marginTop: spacing.sm }} />
        </Card>
      ) : null}

      {data.lists.length === 0 ? (
        <Card>
          <EmptyState
            icon="people-outline"
            title="No lead lists yet"
            description="Import a spreadsheet, or photograph a lead sheet with your camera."
            action={<Button label="Import leads" icon="cloud-upload" onPress={() => router.push("/import")} />}
          />
        </Card>
      ) : (
        data.lists.map((list) => (
          <Card key={list.id} style={s.listCard}>
            <Pressable onPress={() => router.push(`/list/${list.id}`)} style={s.listBody}>
              <View style={s.listHeader}>
                <Title style={{ fontSize: 16, flexShrink: 1 }}>{list.name}</Title>
                <Badge label={pluralize(list.totalLeads, "lead")} />
              </View>

              {list.description ? (
                <Body muted numberOfLines={1} style={{ fontSize: 13, marginTop: 2 }}>
                  {list.description}
                </Body>
              ) : null}

              <View style={s.progressRow}>
                <ProgressBar value={list.completionPct} style={{ flex: 1 }} />
                <Body faint style={{ fontSize: 12 }}>
                  {list.completionPct}%
                </Body>
              </View>

              <Body faint style={{ fontSize: 12, marginTop: 4 }}>
                {list.remaining} remaining · {list.contacted} contacted · updated{" "}
                {formatRelative(list.updatedAt)}
              </Body>
            </Pressable>

            <View style={s.listActions}>
              <Button
                label={list.remaining === 0 ? "Finished" : "Start Dialing"}
                icon={list.remaining === 0 ? "checkmark-circle" : "call"}
                variant={list.remaining === 0 ? "outline" : "primary"}
                size="sm"
                disabled={list.remaining === 0}
                onPress={() => startDialing(list.id)}
                style={{ flex: 1 }}
              />
              <Button
                label="Open"
                variant="secondary"
                size="sm"
                onPress={() => router.push(`/list/${list.id}`)}
              />
            </View>
          </Card>
        ))
      )}

      {data.stats.followUps > 0 ? (
        <Card style={{ marginTop: spacing.lg, padding: spacing.md }}>
          <Pressable onPress={() => router.push("/follow-ups")} style={s.followRow}>
            <Ionicons name="calendar" size={18} color={colors.warning} />
            <Body style={{ flex: 1 }}>
              {pluralize(data.stats.followUps, "follow-up")} scheduled
            </Body>
            <Ionicons name="chevron-forward" size={16} color={colors.textFaint} />
          </Pressable>
        </Card>
      ) : null}
      </ScrollView>

      <Pressable
        onPress={() => setQuickDialOpen((open) => !open)}
        style={[quickDialFab.fab, { bottom: insets.bottom + spacing.lg }]}
        accessibilityLabel={quickDialOpen ? "Close the dialer" : "Dial a number"}
      >
        <Ionicons name={quickDialOpen ? "close" : "call"} size={24} color={colors.onPrimary} />
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  statRow: { flexDirection: "row", gap: spacing.sm },
  listCard: { marginBottom: spacing.md, overflow: "hidden" },
  listBody: { padding: spacing.md },
  listHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  progressRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.md },
  listActions: {
    flexDirection: "row",
    gap: spacing.sm,
    padding: spacing.md,
    paddingTop: 0,
  },
  followRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
});
