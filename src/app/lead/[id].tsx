import { Ionicons } from "@expo/vector-icons";
import { Linking, Platform } from "react-native";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CoworkerNotes } from "@/components/CoworkerNotes";
import { PriorityPanel } from "@/components/LeadPriority";
import {
  AttemptBadge,
  Body,
  Button,
  Card,
  Divider,
  EmptyState,
  Input,
  Label,
  SectionHeader,
  StatusBadge,
  Title,
} from "@/components/ui";
import { nextLineFor, startCall } from "@/services/calls";
import { OUTCOME_LIST, TEMPERATURES, type Temperature } from "@/lib/dialing/outcomes";
import { addressLines, formatAddress, formatDateTime, formatDuration, titleCase } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import {
  addNote,
  deleteLead,
  getLead,
  getLeadHistory,
  getLeadNotes,
  setFollowUp,
  updateLead,
} from "@/services/leads";
import { getSettings } from "@/services/settings";
import { colors, radius, spacing, temperatureColor, type } from "@/theme";

export default function LeadScreen() {
  const { id: raw } = useLocalSearchParams<{ id: string }>();
  const leadId = Number(raw);
  const insets = useSafeAreaInsets();

  const { data, refresh } = useQuery(
    () => ({
      lead: getLead(leadId),
      history: getLeadHistory(leadId),
      notes: getLeadNotes(leadId),
      settings: getSettings(),
    }),
    [leadId],
  );

  const { lead, history, notes, settings } = data;
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    fullName: "",
    company: "",
    email: "",
    phonePrimary: "",
    phoneSecondary: "",
    address: "",
    city: "",
    state: "",
    postalCode: "",
  });

  if (!lead) {
    return (
      <EmptyState
        icon="alert-circle-outline"
        title="Lead not found"
        action={<Button label="Go back" onPress={() => router.back()} />}
      />
    );
  }

  const leadAddress = lead ? formatAddress(lead) : "";
  const addressBlock = lead ? addressLines(lead) : [];

  function openMap() {
    if (!leadAddress) return;
    void Linking.openURL(
      Platform.OS === "ios"
        ? `https://maps.apple.com/?q=${encodeURIComponent(leadAddress)}`
        : `geo:0,0?q=${encodeURIComponent(leadAddress)}`,
    );
  }

  /**
   * The same path the dialer uses.
   *
   * This button used to open `tel:` directly, which meant a call from here was
   * carried by the phone app even on a build with Twilio, counted no attempt,
   * and left no history. Routing it through `startCall` puts it under the same
   * eligibility, attempt-counting and provider rules as everything else.
   */
  async function call() {
    // The same rule the dialer follows: the main number until its attempts are
    // spent, then the alternate. Calling from here used to always take the
    // main number, so a lead already tried twice got a third attempt on it.
    const line = nextLineFor(leadId);
    if (!line) {
      Alert.alert(
        "No attempts left",
        "Both numbers have been tried. Reset the lead if you need to call again.",
      );
      return;
    }

    const result = await startCall({ leadId, line });
    if (!result.ok) {
      Alert.alert("Cannot call", result.message);
      refresh();
      return;
    }
    refresh();
    Alert.alert(
      "Call started",
      `Calling ${line === "secondary" ? lead!.phoneSecondaryDisplay : lead!.phoneDisplay}.` +
        " Record what happened from the dialer.",
    );
  }

  function beginEdit() {
    setForm({
      fullName: lead!.fullName ?? "",
      company: lead!.company ?? "",
      email: lead!.email ?? "",
      phonePrimary: lead!.phonePrimaryRaw ?? lead!.phoneDisplay ?? "",
      phoneSecondary: lead!.phoneSecondaryRaw ?? lead!.phoneSecondaryDisplay ?? "",
      address: lead!.address ?? "",
      city: lead!.city ?? "",
      state: lead!.state ?? "",
      postalCode: lead!.postalCode ?? "",
    });
    setEditing(true);
  }

  function save() {
    updateLead(leadId, {
      fullName: form.fullName.trim() || null,
      company: form.company.trim() || null,
      email: form.email.trim() || null,
      phonePrimary: form.phonePrimary.trim() || null,
      phoneSecondary: form.phoneSecondary.trim() || null,
      address: form.address.trim() || null,
      city: form.city.trim() || null,
      state: form.state.trim() || null,
      postalCode: form.postalCode.trim() || null,
    });
    setEditing(false);
    refresh();
  }

  function markDnc() {
    Alert.alert(
      "Add to Do Not Call?",
      "This number will be blocked permanently — across every list, and in anything you import later.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Do Not Call",
          style: "destructive",
          onPress: () => {
            updateLead(leadId, { isDnc: true });
            refresh();
          },
        },
      ],
    );
  }

  function remove() {
    Alert.alert("Delete this lead?", "Its notes and call history are removed too.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          deleteLead(leadId);
          router.back();
        },
      },
    ]);
  }

  return (
    <ScrollView
      contentContainerStyle={{ padding: spacing.lg, paddingBottom: insets.bottom + spacing.xxl }}
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen options={{ title: lead.fullName || "Lead" }} />

      {/* Identity + call */}
      <Card style={{ padding: spacing.lg }}>
        {editing ? (
          <View style={{ gap: spacing.sm }}>
            <Label>Name</Label>
            <Input value={form.fullName} onChangeText={(v) => setForm((f) => ({ ...f, fullName: v }))} />
            <Label>Company</Label>
            <Input value={form.company} onChangeText={(v) => setForm((f) => ({ ...f, company: v }))} />
            <Label>Phone</Label>
            <Input
              value={form.phonePrimary}
              onChangeText={(v) => setForm((f) => ({ ...f, phonePrimary: v }))}
              keyboardType="phone-pad"
            />
            <Label>Alternate phone</Label>
            <Input
              value={form.phoneSecondary}
              onChangeText={(v) => setForm((f) => ({ ...f, phoneSecondary: v }))}
              keyboardType="phone-pad"
            />
            <Label>Email</Label>
            <Input
              value={form.email}
              onChangeText={(v) => setForm((f) => ({ ...f, email: v }))}
              autoCapitalize="none"
              keyboardType="email-address"
            />
            <Label>Address</Label>
            <Input
              value={form.address}
              onChangeText={(v) => setForm((f) => ({ ...f, address: v }))}
              autoCapitalize="words"
            />
            <Label>City</Label>
            <Input
              value={form.city}
              onChangeText={(v) => setForm((f) => ({ ...f, city: v }))}
              autoCapitalize="words"
            />
            {/* State and postcode share a row: both are short, and pairing them
              * keeps the form from running off the bottom of the sheet. */}
            <View style={{ flexDirection: "row", gap: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <Label>State</Label>
                <Input
                  value={form.state}
                  onChangeText={(v) => setForm((f) => ({ ...f, state: v }))}
                  autoCapitalize="characters"
                />
              </View>
              <View style={{ flex: 1 }}>
                <Label>Postal code</Label>
                <Input
                  value={form.postalCode}
                  onChangeText={(v) => setForm((f) => ({ ...f, postalCode: v }))}
                  autoCapitalize="characters"
                />
              </View>
            </View>
            <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
              <Button label="Save" icon="checkmark" onPress={save} style={{ flex: 1 }} />
              <Button label="Cancel" variant="ghost" onPress={() => setEditing(false)} />
            </View>
          </View>
        ) : (
          <>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: spacing.sm }}>
              <Title style={{ flex: 1 }}>{lead.fullName || "Unnamed lead"}</Title>
              <Pressable onPress={beginEdit} hitSlop={10}>
                <Ionicons name="create-outline" size={19} color={colors.textMuted} />
              </Pressable>
            </View>

            {lead.company ? (
              <Body muted style={{ marginTop: 2 }}>
                {lead.company}
              </Body>
            ) : null}

            <Body style={{ fontSize: 20, fontWeight: "700", marginTop: spacing.md, ...type.tabular }}>
              {lead.phoneDisplay || "No valid phone number"}
            </Body>
            {lead.phoneSecondaryDisplay ? (
              <Body muted style={{ fontSize: 14, ...type.tabular }}>
                Alt · {lead.phoneSecondaryDisplay}
              </Body>
            ) : null}

            {/* Directly under the number: on a lead sheet the address is the
              * second thing you reach for, and tapping it opens directions. */}
            {addressBlock.length > 0 ? (
              <Pressable onPress={openMap} hitSlop={6}>
                <View style={s.addressRow}>
                  <Ionicons
                    name="location-outline"
                    size={14}
                    color={colors.textFaint}
                    style={{ marginTop: 3 }}
                  />
                  <View style={{ flex: 1 }}>
                    {addressBlock.map((line, i) => (
                      <Body
                        key={line}
                        muted={i === 0}
                        faint={i > 0}
                        style={{ fontSize: 14 }}
                        numberOfLines={2}
                      >
                        {line}
                      </Body>
                    ))}
                  </View>
                </View>
              </Pressable>
            ) : null}

            {lead.email ? (
              <Body muted style={{ fontSize: 14, marginTop: 2 }}>
                {lead.email}
              </Body>
            ) : null}

            <View style={{ flexDirection: "row", gap: spacing.sm, alignItems: "center", marginTop: spacing.md }}>
              <StatusBadge status={lead.status} isDnc={lead.isDnc} />
              <AttemptBadge count={lead.attemptCount} max={settings.maxAttempts} />
            </View>

            <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.lg }}>
              <Button
                label="Call"
                icon="call"
                onPress={() => void call()}
                disabled={!lead.phonePrimary || lead.isDnc}
                style={{ flex: 1 }}
              />
              {!lead.isDnc ? (
                <Button label="Do Not Call" icon="ban" variant="outline" onPress={markDnc} />
              ) : null}
            </View>
          </>
        )}
      </Card>

      {/* Calling priority — the full working, since there is room for it here */}
      <Card style={{ padding: spacing.md, marginTop: spacing.md }}>
        <Label>Calling priority</Label>
        <View style={{ marginTop: spacing.sm }}>
          <PriorityPanel priority={lead.priority} maxAttempts={settings.maxAttempts} detailed />
        </View>
      </Card>

      {/* Temperature */}
      <Card style={{ padding: spacing.md, marginTop: spacing.md }}>
        <Label>Temperature</Label>
        <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
          {TEMPERATURES.map((t) => {
            const active = lead.temperature === t;
            return (
              <Pressable
                key={t}
                onPress={() => {
                  updateLead(leadId, { temperature: t as Temperature });
                  refresh();
                }}
                style={[
                  s.chip,
                  active && {
                    backgroundColor: t === "unclassified" ? colors.surfaceRaised : temperatureColor[t],
                    borderColor: "transparent",
                  },
                ]}
              >
                <Body
                  style={{
                    fontSize: 13,
                    fontWeight: "600",
                    color: active ? (t === "unclassified" ? colors.text : "#0B1220") : colors.textMuted,
                  }}
                >
                  {t === "unclassified" ? "None" : titleCase(t)}
                </Body>
              </Pressable>
            );
          })}
        </View>
      </Card>

      {/* Follow-up */}
      <Card style={{ padding: spacing.md, marginTop: spacing.md }}>
        <SectionHeader>Follow-up</SectionHeader>
        {lead.followUpAt ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
            <Ionicons name="calendar" size={16} color={colors.warning} />
            <View style={{ flex: 1 }}>
              <Body style={{ fontSize: 14, color: colors.warning }}>{formatDateTime(lead.followUpAt)}</Body>
              {lead.followUpNote ? (
                <Body faint style={{ fontSize: 12 }}>
                  {lead.followUpNote}
                </Body>
              ) : null}
            </View>
            <Button
              label="Clear"
              variant="ghost"
              size="sm"
              onPress={() => {
                setFollowUp(leadId, null);
                refresh();
              }}
            />
          </View>
        ) : (
          <View style={{ flexDirection: "row", gap: spacing.sm }}>
            <Button
              label="In 1 hour"
              variant="secondary"
              size="sm"
              onPress={() => {
                setFollowUp(leadId, Math.floor(Date.now() / 1000) + 3600);
                refresh();
              }}
            />
            <Button
              label="Tomorrow"
              variant="secondary"
              size="sm"
              onPress={() => {
                const d = new Date();
                d.setDate(d.getDate() + 1);
                d.setHours(10, 0, 0, 0);
                setFollowUp(leadId, Math.floor(d.getTime() / 1000));
                refresh();
              }}
            />
            <Button
              label="Next week"
              variant="secondary"
              size="sm"
              onPress={() => {
                const d = new Date();
                d.setDate(d.getDate() + 7);
                d.setHours(10, 0, 0, 0);
                setFollowUp(leadId, Math.floor(d.getTime() / 1000));
                refresh();
              }}
            />
          </View>
        )}
      </Card>

      {/* Notes */}
      <Card style={{ padding: spacing.md, marginTop: spacing.md }}>
        <SectionHeader>Notes</SectionHeader>
        <View style={{ flexDirection: "row", gap: spacing.sm }}>
          <Input
            value={note}
            onChangeText={setNote}
            placeholder="Add a note"
            style={{ flex: 1 }}
            onSubmitEditing={() => {
              if (note.trim()) {
                addNote(leadId, note.trim());
                setNote("");
                refresh();
              }
            }}
          />
          <Button
            label="Add"
            variant="secondary"
            disabled={!note.trim()}
            onPress={() => {
              addNote(leadId, note.trim());
              setNote("");
              refresh();
            }}
          />
        </View>

        {/* What arrived with the lead: the sheet's comment and any colleague
          * columns, both verbatim. The same block the dialer shows, so the
          * two screens cannot disagree about what was written. */}
        <View style={{ marginTop: spacing.md }}>
          <CoworkerNotes stored={lead.coworkerNotes} imported={lead.notes} />
        </View>

        {notes.length === 0 ? (
          <Body faint style={{ fontSize: 12, marginTop: spacing.md }}>
            No notes yet.
          </Body>
        ) : (
          <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
            {notes.map((n) => (
              <View key={n.id} style={s.noteRow}>
                <Body style={{ fontSize: 13 }}>{n.body}</Body>
                <Body faint style={{ fontSize: 11, marginTop: 2 }}>
                  {formatDateTime(n.createdAt)}
                </Body>
              </View>
            ))}
          </View>
        )}
      </Card>

      {/* History */}
      <Card style={{ padding: spacing.md, marginTop: spacing.md }}>
        <SectionHeader>Call history</SectionHeader>
        {history.length === 0 ? (
          <Body faint style={{ fontSize: 13 }}>
            No calls yet.
          </Body>
        ) : (
          <View style={{ gap: spacing.sm }}>
            {history.map((attempt) => (
              <View key={attempt.id} style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                <View style={s.attemptDot}>
                  <Body style={{ fontSize: 11, fontWeight: "700", color: colors.textMuted }}>
                    {attempt.attemptNumber}
                  </Body>
                </View>
                <View style={{ flex: 1 }}>
                  <Body style={{ fontSize: 13 }}>
                    {attempt.outcome
                      ? (OUTCOME_LIST.find((o) => o.value === attempt.outcome)?.label ?? attempt.outcome)
                      : "No result recorded"}
                  </Body>
                  <Body faint style={{ fontSize: 11 }}>
                    {formatDateTime(attempt.startedAt ?? attempt.createdAt)}
                    {attempt.durationSeconds ? ` · ${formatDuration(attempt.durationSeconds)}` : ""}
                  </Body>
                </View>
              </View>
            ))}
          </View>
        )}
      </Card>

      <Button label="Delete lead" icon="trash" variant="ghost" onPress={remove} style={{ marginTop: spacing.lg }} />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
  },
  addressRow: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: 4 },
  noteRow: { backgroundColor: colors.surfaceMuted, borderRadius: radius.md, padding: spacing.sm },
  attemptDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.surfaceMuted,
    alignItems: "center",
    justifyContent: "center",
  },
});
