import { Ionicons } from "@expo/vector-icons";
import { ensureCallerIdOrPrompt, promptCallerIdVerification } from "@/lib/callerId/prompt";
import { Linking, Platform } from "react-native";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View, type TextInputProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CoworkerNotes } from "@/components/CoworkerNotes";
import { FollowUpModal } from "@/components/FollowUpModal";
import { hud } from "@/components/dialer/surfaces";
import { Pill } from "@/components/Pill";
import { AttemptBadge, Button, EmptyState, GlowCard, Input, StatusBadge } from "@/components/ui";
import { checkCallAllowed } from "@/lib/entitlements/freeTier";
import { showPaywall } from "@/lib/entitlements/useFreeTier";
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
import { posthog } from "@/lib/posthog";

/** A field in the edit form: small caps label over a dark input. */
function Field({ label, style, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={style}>
      <Text style={s.fieldLabel}>{label}</Text>
      <Input placeholderTextColor={colors.textFaint} style={s.input} {...props} />
    </View>
  );
}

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
  // The same date-and-time sheet the dialer uses for a follow-up.
  const [followUpOpen, setFollowUpOpen] = useState(false);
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
    if (!checkCallAllowed().allowed) {
      showPaywall("call_limit");
      return;
    }
    if (!ensureCallerIdOrPrompt()) return;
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
      if (result.code === "call_limit") showPaywall("call_limit");
      else if (result.code === "list_locked") showPaywall("list_limit");
      else if (result.code === "caller_id_unverified") promptCallerIdVerification();
      else Alert.alert("Cannot call", result.message);
      refresh();
      return;
    }
    posthog?.capture("lead_call_started", {
      line,
    });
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
    posthog?.capture("lead_updated", {
      updated_fields: ["name", "company", "email", "phone", "address", "city", "state", "postal_code"],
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
            posthog?.capture("lead_marked_do_not_call");
            refresh();
          },
        },
      ],
    );
  }

  function scheduleFollowUp(whenSeconds: number, scheduleMethod: "one_hour" | "tomorrow" | "next_week" | "custom") {
    setFollowUp(leadId, whenSeconds);
    posthog?.capture("follow_up_scheduled", {
      schedule_method: scheduleMethod,
      delay_seconds: Math.max(0, whenSeconds - Math.floor(Date.now() / 1000)),
    });
    refresh();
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
      style={{ backgroundColor: colors.hudBackground }}
      contentContainerStyle={{ padding: spacing.lg, paddingBottom: insets.bottom + spacing.xxl }}
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen
        options={{
          title: lead.fullName || "Lead",
          headerStyle: { backgroundColor: colors.hudBackground },
          contentStyle: { backgroundColor: colors.hudBackground },
        }}
      />

      {/* Identity + call */}
      <GlowCard radius={22} contentStyle={{ padding: 18 }}>
        {editing ? (
          <View style={{ gap: spacing.md }}>
            <Text style={s.cardTitle}>Edit lead</Text>
            <Field label="NAME" value={form.fullName} onChangeText={(v) => setForm((f) => ({ ...f, fullName: v }))} />
            <Field label="COMPANY" value={form.company} onChangeText={(v) => setForm((f) => ({ ...f, company: v }))} />
            <Field
              label="PHONE"
              value={form.phonePrimary}
              onChangeText={(v) => setForm((f) => ({ ...f, phonePrimary: v }))}
              keyboardType="phone-pad"
            />
            <Field
              label="ALTERNATE PHONE"
              value={form.phoneSecondary}
              onChangeText={(v) => setForm((f) => ({ ...f, phoneSecondary: v }))}
              keyboardType="phone-pad"
            />
            <Field
              label="EMAIL"
              value={form.email}
              onChangeText={(v) => setForm((f) => ({ ...f, email: v }))}
              autoCapitalize="none"
              keyboardType="email-address"
            />
            <Field
              label="ADDRESS"
              value={form.address}
              onChangeText={(v) => setForm((f) => ({ ...f, address: v }))}
              autoCapitalize="words"
            />
            <Field
              label="CITY"
              value={form.city}
              onChangeText={(v) => setForm((f) => ({ ...f, city: v }))}
              autoCapitalize="words"
            />
            {/* State and postcode share a row: both are short, and pairing them
              * keeps the form from running off the bottom of the sheet. */}
            <View style={{ flexDirection: "row", gap: spacing.sm }}>
              <Field
                label="STATE"
                style={{ flex: 1 }}
                value={form.state}
                onChangeText={(v) => setForm((f) => ({ ...f, state: v }))}
                autoCapitalize="characters"
              />
              <Field
                label="POSTAL CODE"
                style={{ flex: 1 }}
                value={form.postalCode}
                onChangeText={(v) => setForm((f) => ({ ...f, postalCode: v }))}
                autoCapitalize="characters"
              />
            </View>
            <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.xs }}>
              <Button label="Save" icon="checkmark" variant="accent" size="pill" glow onPress={save} style={{ flex: 1 }} />
              <Pill label="Cancel" onPress={() => setEditing(false)} style={{ height: 48, borderRadius: 24 }} />
            </View>
          </View>
        ) : (
          <>
            <View style={s.nameRow}>
              <Text style={s.name}>{lead.fullName || "Unnamed lead"}</Text>
              <Pressable onPress={beginEdit} hitSlop={10} accessibilityRole="button" accessibilityLabel="Edit lead">
                <Ionicons name="create-outline" size={20} color={colors.bubbleAccent} />
              </Pressable>
            </View>

            {lead.company ? <Text style={s.company}>{lead.company}</Text> : null}

            <Text style={s.phone}>{lead.phoneDisplay || "No valid phone number"}</Text>
            {lead.phoneSecondaryDisplay ? <Text style={s.alt}>Alt · {lead.phoneSecondaryDisplay}</Text> : null}

            {/* Directly under the number: on a lead sheet the address is the
              * second thing you reach for, and tapping it opens directions. */}
            {addressBlock.length > 0 ? (
              <Pressable onPress={openMap} hitSlop={6} style={s.addressRow} accessibilityRole="link">
                <Ionicons name="location-outline" size={16} color={colors.hudMuted} style={{ marginTop: 2 }} />
                <View style={{ flex: 1 }}>
                  {addressBlock.map((line) => (
                    <Text key={line} style={s.muted} numberOfLines={2}>
                      {line}
                    </Text>
                  ))}
                </View>
              </Pressable>
            ) : null}

            {lead.email ? <Text style={[s.muted, { fontSize: 14, marginTop: 4 }]}>{lead.email}</Text> : null}

            <View style={s.badges}>
              <StatusBadge status={lead.status} isDnc={lead.isDnc} />
              <AttemptBadge count={lead.attemptCount} max={settings.maxAttempts} />
            </View>

            <View style={s.divider} />

            <View style={{ flexDirection: "row", gap: spacing.sm }}>
              <Button
                label="Call"
                icon="call"
                variant="accent"
                size="pill"
                glow
                onPress={() => void call()}
                disabled={!lead.phonePrimary || lead.isDnc}
                style={{ flex: 1 }}
              />
              {!lead.isDnc ? (
                <Pill label="Do Not Call" icon="ban" tone="danger" onPress={markDnc} style={{ height: 48, borderRadius: 24 }} />
              ) : null}
            </View>
          </>
        )}
      </GlowCard>

      {/* Temperature */}
      <View style={[hud.quietCard, s.section]}>
        <Text style={s.cardTitle}>Temperature</Text>
        <View style={s.chipRow}>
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
                    backgroundColor: t === "unclassified" ? colors.hudAvatar : temperatureColor[t],
                    borderColor: "transparent",
                  },
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: "700",
                    color: active ? (t === "unclassified" ? colors.text : colors.onAccent) : colors.hudMuted,
                  }}
                >
                  {t === "unclassified" ? "None" : titleCase(t)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Follow-up */}
      <View style={[hud.quietCard, s.section]}>
        <Text style={s.cardTitle}>Follow-up</Text>
        {lead.followUpAt ? (
          <View style={s.followRow}>
            <Ionicons name="calendar" size={16} color={colors.warning} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 15, fontWeight: "600", color: colors.warning }}>
                {formatDateTime(lead.followUpAt)}
              </Text>
              {lead.followUpNote ? <Text style={s.meta}>{lead.followUpNote}</Text> : null}
            </View>
            <Pill label="Change" icon="calendar-outline" onPress={() => setFollowUpOpen(true)} />
            <Pill
              label="Clear"
              onPress={() => {
                setFollowUp(leadId, null);
                refresh();
              }}
            />
          </View>
        ) : (
          <View style={s.chipRow}>
            <Pill
              label="In 1 hour"
              tone="accent"
              onPress={() => {
                scheduleFollowUp(Math.floor(Date.now() / 1000) + 3600, "one_hour");
              }}
            />
            <Pill
              label="Tomorrow"
              tone="accent"
              onPress={() => {
                const d = new Date();
                d.setDate(d.getDate() + 1);
                d.setHours(10, 0, 0, 0);
                scheduleFollowUp(Math.floor(d.getTime() / 1000), "tomorrow");
              }}
            />
            <Pill
              label="Next week"
              tone="accent"
              onPress={() => {
                const d = new Date();
                d.setDate(d.getDate() + 7);
                d.setHours(10, 0, 0, 0);
                scheduleFollowUp(Math.floor(d.getTime() / 1000), "next_week");
              }}
            />
            <Pill
              label="Pick date"
              icon="calendar-outline"
              tone="accent"
              onPress={() => setFollowUpOpen(true)}
            />
          </View>
        )}
      </View>

      {/* Notes */}
      <View style={[hud.quietCard, s.section]}>
        <Text style={s.cardTitle}>Notes</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.md }}>
          <Input
            value={note}
            onChangeText={setNote}
            placeholder="Add a note"
            placeholderTextColor={colors.textFaint}
            style={[s.input, { flex: 1 }]}
            onSubmitEditing={() => {
              if (note.trim()) {
                addNote(leadId, note.trim());
                setNote("");
                refresh();
              }
            }}
          />
          <Pill
            label="Add"
            tone="accent"
            disabled={!note.trim()}
            onPress={() => {
              addNote(leadId, note.trim());
              setNote("");
              refresh();
            }}
            style={{ height: 44, borderRadius: 22 }}
          />
        </View>

        {/* What arrived with the lead: the sheet's comment and any colleague
          * columns, both verbatim. The same block the dialer shows, so the
          * two screens cannot disagree about what was written. */}
        <View style={{ marginTop: spacing.lg }}>
          <CoworkerNotes stored={lead.coworkerNotes} imported={lead.notes} />
        </View>

        {notes.length === 0 ? (
          <Text style={[s.meta, { fontSize: 13 }]}>No notes yet.</Text>
        ) : (
          <View style={{ gap: spacing.sm }}>
            {notes.map((n) => (
              <View key={n.id} style={s.noteRow}>
                <Text style={{ fontSize: 14, color: colors.text }}>{n.body}</Text>
                <Text style={s.meta}>{formatDateTime(n.createdAt)}</Text>
              </View>
            ))}
          </View>
        )}
      </View>

      {/* History */}
      <View style={[hud.quietCard, s.section]}>
        <Text style={s.cardTitle}>Call history</Text>
        {history.length === 0 ? (
          <Text style={[s.meta, { fontSize: 13, marginTop: spacing.sm }]}>No calls yet.</Text>
        ) : (
          <View style={{ gap: spacing.md, marginTop: spacing.md }}>
            {history.map((attempt) => (
              <View key={attempt.id} style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                <View style={s.attemptDot}>
                  <Text style={{ fontSize: 11, fontWeight: "700", color: colors.hudMuted }}>
                    {attempt.attemptNumber}
                  </Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, color: colors.text }}>
                    {attempt.outcome
                      ? (OUTCOME_LIST.find((o) => o.value === attempt.outcome)?.label ?? attempt.outcome)
                      : "No result recorded"}
                  </Text>
                  <Text style={s.meta}>
                    {formatDateTime(attempt.startedAt ?? attempt.createdAt)}
                    {attempt.durationSeconds ? ` · ${formatDuration(attempt.durationSeconds)}` : ""}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        )}
      </View>

      <Pill label="Delete lead" icon="trash" tone="danger" onPress={remove} style={{ marginTop: spacing.xl, height: 44, borderRadius: 22 }} />

      <FollowUpModal
        visible={followUpOpen}
        initial={lead.followUpAt ?? null}
        onCancel={() => setFollowUpOpen(false)}
        onConfirm={(whenSeconds) => {
          setFollowUpOpen(false);
          scheduleFollowUp(whenSeconds, "custom");
        }}
      />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  nameRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  name: { flex: 1, color: colors.text, fontSize: 30, fontWeight: "700", lineHeight: 36 },
  company: { color: colors.hudMuted, fontSize: 15, marginTop: 2 },
  phone: { color: colors.hudMuted, fontSize: 20, marginTop: spacing.sm, ...type.tabular },
  alt: { color: colors.hudMuted, fontSize: 14, marginTop: 2, ...type.tabular },
  muted: { color: colors.hudMuted, fontSize: 15 },
  addressRow: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: spacing.sm },
  badges: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.md },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginVertical: spacing.lg },

  section: { marginTop: spacing.md },
  cardTitle: { color: colors.text, fontSize: 17, fontWeight: "700" },
  meta: { fontSize: 12, marginTop: 2, color: colors.hudMuted },

  fieldLabel: { color: colors.hudMuted, fontSize: 11, fontWeight: "700", letterSpacing: 2, marginBottom: 6 },
  input: { backgroundColor: colors.hudBackground, borderColor: colors.hudBorder, borderRadius: 14 },

  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.md },
  chip: {
    paddingHorizontal: 12,
    height: 30,
    justifyContent: "center",
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.hudBorder,
    backgroundColor: colors.hudBackground,
  },
  followRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.md },
  noteRow: {
    backgroundColor: colors.hudBackground,
    borderWidth: 1,
    borderColor: colors.hudBorder,
    borderRadius: 12,
    padding: spacing.sm,
  },
  attemptDot: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.hudAvatar,
    alignItems: "center",
    justifyContent: "center",
  },
});
