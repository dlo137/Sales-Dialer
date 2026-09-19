import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AppState,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  AttemptBadge,
  Badge,
  Body,
  Button,
  Card,
  Divider,
  EmptyState,
  Input,
  Label,
  PriorityBadge,
  Stat,
  StatusBadge,
  Title,
} from "@/components/ui";
import { CallProgress } from "@/components/CallProgress";
import { CoworkerNotes } from "@/components/CoworkerNotes";
import { PriorityBreakdown } from "@/components/LeadPriority";
import { CallDiagnosticsPanel } from "@/components/CallDiagnosticsPanel";
import { FollowUpModal } from "@/components/FollowUpModal";
import { OUTCOME_LIST, TEMPERATURES, type Outcome, type Temperature } from "@/lib/dialing/outcomes";
import {
  addressLines,
  formatAddress,
  formatDateTime,
  formatDuration,
  formatRelative,
  titleCase,
} from "@/lib/format";
import { describeCallProvider, getCallProvider, getLastTwilioFailure } from "@/lib/calling";
import { endingFromMessage } from "@/lib/calling/endings";
import { useQuery } from "@/lib/use-query";
import {
  cancelAttempt,
  nextLineFor,
  recordDisposition,
  reapAbandonedAttempts,
  redialCall,
  startCall,
  type CallStarted,
} from "@/services/calls";
import { addNote, getLeadHistory, getLeadNotes, updateLead } from "@/services/leads";
import { getList } from "@/services/lists";
import {
  moveToNextLead,
  nextUnvisitedLead,
  sessionSnapshot,
  setCurrentLead,
  skipLead,
  setSessionStatus,
} from "@/services/sessions";
import { delayForMode, getSettings } from "@/services/settings";
import { colors, radius, spacing, temperatureColor, type } from "@/theme";

/**
 * The dialer.
 *
 * Handing off to the system dialer means the app is backgrounded during the
 * call, so the flow is built around leaving and returning: the lead stays on
 * screen, a timer runs from the moment the dialer opened, and the disposition
 * bar is waiting the instant the user comes back.
 */
export default function DialerScreen() {
  const { sessionId: raw } = useLocalSearchParams<{ sessionId: string }>();
  const sessionId = Number(raw);
  const insets = useSafeAreaInsets();

  const { data, refresh } = useQuery(() => {
    const snapshot = sessionSnapshot(sessionId);
    return {
      snapshot,
      settings: getSettings(),
      list: snapshot ? getList(snapshot.session.listId) : null,
      // Read with the rest rather than memoized: which provider carries a call
      // is now a setting, and it can change between one call and the next.
      callProvider: describeCallProvider(),
      history: snapshot?.currentLead ? getLeadHistory(snapshot.currentLead.id) : [],
      notes: snapshot?.currentLead ? getLeadNotes(snapshot.currentLead.id) : [],
    };
  }, [sessionId]);

  const { snapshot, settings, list, history, notes, callProvider } = data;

  /** The attempt currently out at the system dialer, if any. */
  const [liveAttempt, setLiveAttempt] = useState<{ id: number; startedAt: number } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [note, setNote] = useState("");
  const [countdown, setCountdown] = useState<number | null>(null);
  const [followUpOpen, setFollowUpOpen] = useState(false);
  // Screen-level, so the breakdown stays open from lead to lead once asked for.
  const [priorityOpen, setPriorityOpen] = useState(false);
  /**
   * Where the call is in its life.
   *
   * "starting" covers token fetch and `voice.connect`; "live" is only entered
   * once Twilio has reported the call ringing or connected. An inserted
   * attempt row is not enough — that was what put a live-looking sheet on
   * screen for calls that never rang.
   */
  const [callPhase, setCallPhase] = useState<"idle" | "starting" | "live">("idle");
  const [lastCallError, setLastCallError] = useState<string | null>(null);
  /** Which number the next attempt on this lead uses, and why. */
  const [nextLine, setNextLine] = useState<"primary" | "secondary">("primary");
  const [nextReason, setNextReason] = useState<string | null>(null);
  /**
   * The leads this screen has shown, in order, and where the arrows are
   * pointing in that trail.
   *
   * This is navigation, not progress: which lead the session is on lives in
   * SQLite, so a reload still resumes correctly — it just starts a new trail,
   * because "leads I looked at a moment ago" stops being meaningful once the
   * screen has gone.
   */
  const [trail, setTrail] = useState<{ leadIds: number[]; index: number }>({
    leadIds: [],
    index: -1,
  });
  /** Outcome the dialer recorded on the user's behalf, shown so it is not a surprise. */
  const [autoOutcome, setAutoOutcome] = useState<string | null>(null);
  const dialingRef = useRef(false);

  const lead = snapshot?.currentLead ?? null;
  const session = snapshot?.session ?? null;
  const paused = session?.status === "paused";
  const mode = session?.dialingMode ?? "manual";

  const haptic = useCallback(
    (style: Haptics.ImpactFeedbackStyle = Haptics.ImpactFeedbackStyle.Medium) => {
      if (settings.hapticsEnabled) void Haptics.impactAsync(style).catch(() => {});
    },
    [settings.hapticsEnabled],
  );

  /* ------------------------------------------------------------- timer --- */

  /**
   * Twilio records `endedAt` the moment the call drops, which is what makes the
   * call over — not the disposition, which comes later. The clock has to stop
   * there, or a finished call keeps counting as though it were still running.
   */
  const callEndedAt = snapshot?.activeAttempt?.endedAt ?? null;

  useEffect(() => {
    if (!liveAttempt) return;

    if (callEndedAt) {
      // Freeze on the real duration rather than wherever the tick happened to be.
      setElapsed(Math.max(0, callEndedAt - liveAttempt.startedAt));
      return;
    }

    const tick = () =>
      setElapsed(Math.max(0, Math.floor(Date.now() / 1000) - liveAttempt.startedAt));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [liveAttempt, callEndedAt]);

  // A DIALING attempt outlives the process, but `liveAttempt` does not — so on
  // a fresh mount the screen has no idea a call was ever placed. Adopt the one
  // belonging to the lead on screen so its outcome can still be recorded, and
  // close any left over from other leads; those are unreachable and would
  // otherwise refuse every future call with "Another call is still open".
  const reconciledRef = useRef(false);
  useEffect(() => {
    if (!snapshot || reconciledRef.current) return;
    reconciledRef.current = true;

    reapAbandonedAttempts(snapshot.currentLead?.id);

    const open = snapshot.activeAttempt;
    if (open) {
      setLiveAttempt({ id: open.id, startedAt: open.startedAt ?? Math.floor(Date.now() / 1000) });
    }
  }, [snapshot]);

  // Twilio reports Ringing/Connected by writing to the attempt row, and the
  // screen has no other way to hear about it, so poll while the sheet is up.
  // A lead the dialer reaches having already been worked — in an earlier
  // session, or from the lead screen — must resume on the number it is up to.
  useEffect(() => {
    if (!lead || liveAttempt) return;
    setNextLine(nextLineFor(lead.id) ?? "primary");
  }, [lead, liveAttempt]);

  const callActive = callProvider.inApp && callPhase !== "idle";
  useEffect(() => {
    if (!callActive) return;
    const timer = setInterval(refresh, 1000);
    return () => clearInterval(timer);
  }, [callActive, refresh]);

  // Re-read when the app comes back from the dialer, so the screen is current
  // the moment the user returns.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  /* -------------------------------------------------------------- call --- */

  const placeCall = useCallback(
    async (line: "primary" | "secondary" = "primary") => {
      if (dialingRef.current || !lead) return;
      dialingRef.current = true;
      setCountdown(null);

      // An attempt is still open when the user came back from the dialer
      // without recording an outcome, so this press is a redial: close that
      // attempt and count a new one rather than being rejected as a duplicate.
      setCallPhase("starting");
      setLastCallError(null);
      setAutoOutcome(null);

      let result;
      try {
        result = liveAttempt
          ? await redialCall({ leadId: lead.id, sessionId, line })
          : await startCall({ leadId: lead.id, sessionId, line });
      } catch (error) {
        // Anything thrown here used to leave `dialingRef` stuck true, which
        // made every later tap of CALL return silently — the button simply
        // stopped working, with no modal and no error.
        setCallPhase("idle");
        const detail = error instanceof Error ? error.message : "The call could not be started.";
        setLastCallError(detail);
        Alert.alert("Call failed", detail);
        refresh();
        return;
      } finally {
        dialingRef.current = false;
      }

      if (!result.ok) {
        // The call never started, so nothing may look live. `result.message`
        // now carries Twilio's own code and text.
        setCallPhase("idle");
        const failure = getLastTwilioFailure();
        const detail = failure
          ? `${result.message}

Stage: ${failure.stage}${failure.code !== undefined ? ` · code ${failure.code}` : ""}`
          : result.message;
        setLastCallError(detail);
        Alert.alert(liveAttempt ? "Cannot redial" : "Call failed", detail);
        refresh();
        return;
      }

      setCallPhase("live");

      haptic(Haptics.ImpactFeedbackStyle.Heavy);
      const started = result as CallStarted;
      setLiveAttempt({ id: started.attempt.id, startedAt: started.attempt.startedAt ?? Math.floor(Date.now() / 1000) });
      setElapsed(0);
      refresh();
    },
    [lead, sessionId, refresh, haptic, liveAttempt],
  );

  /* ------------------------------------------------------- disposition --- */

  const advance = useCallback(() => {
    moveToNextLead(sessionId, true);
    setLiveAttempt(null);
    setElapsed(0);
    setNote("");
    setCallPhase("idle");
    setNextLine("primary");
    setNextReason(null);
    refresh();

    // Continuous and fast modes queue the next call; manual waits for a tap.
    if (mode !== "manual" && !paused) {
      const delay = delayForMode(settings, mode);
      setCountdown(delay > 0 ? delay : 0);
    }
  }, [sessionId, refresh, mode, paused, settings]);

  /**
   * Keep the same lead on screen for its next number or next attempt.
   *
   * Mirrors `advance` for the case where the queue must not move on. Manual
   * mode waits for a tap, as it does everywhere else; the automatic modes
   * count down and redial on their own.
   */
  const stayOnLead = useCallback(
    (line: "primary" | "secondary", reason: string) => {
      setLiveAttempt(null);
      setElapsed(0);
      setNote("");
      setCallPhase("idle");
      setNextLine(line);
      setNextReason(reason);
      refresh();

      if (mode !== "manual" && !paused) {
        const delay = delayForMode(settings, mode);
        setCountdown(delay > 0 ? delay : 0);
      }
    },
    [refresh, mode, paused, settings],
  );

  const disposition = useCallback(
    (outcome: Outcome, extra?: { followUpAt?: number | null; followUpNote?: string }) => {
      if (!liveAttempt) return;
      const result = recordDisposition({
        attemptId: liveAttempt.id,
        outcome,
        note: note.trim() || undefined,
        durationSeconds: elapsed,
        followUpAt: extra?.followUpAt,
        followUpNote: extra?.followUpNote,
      });
      haptic(Haptics.ImpactFeedbackStyle.Light);

      /**
       * A lead is worked to exhaustion before the queue moves on: the main
       * number up to the attempt limit, then the alternate once, then the next
       * person. The rule lives in `planNextAction`; this only carries it out.
       */
      if (result?.next.kind === "retry") {
        stayOnLead(result.next.line, result.next.reason);
        return;
      }

      advance();
    },
    [liveAttempt, note, elapsed, advance, haptic, stayOnLead],
  );

  /**
   * Record the obvious outcome so unattended dialing keeps moving.
   *
   * Continuous and Fast are meant to run without a tap between calls, but the
   * queue only advances once an outcome exists — so a call nobody answered
   * used to stop the session dead, waiting for someone to press "No answer".
   *
   * Only where the answer is not a judgement call:
   *   - never in Manual, which is a person driving,
   *   - never once they picked up, because what was said is the user's to
   *     classify,
   *   - only when Twilio named an ending that maps to one outcome.
   * Anything else waits, as it did before.
   */
  const autoRecorded = useRef<number | null>(null);

  useEffect(() => {
    if (mode === "manual" || paused) return;
    if (!liveAttempt || !callEndedAt) return;

    const attempt = snapshot?.activeAttempt;
    if (attempt?.answeredAt) return;
    if (autoRecorded.current === liveAttempt.id) return;

    const outcome = endingFromMessage(attempt?.errorMessage)?.suggestedOutcome;
    if (!outcome) return;

    // Guarded by attempt id: the screen re-reads every second while a call is
    // up, and this must fire once.
    autoRecorded.current = liveAttempt.id;
    setAutoOutcome(outcome);
    disposition(outcome);
  }, [mode, paused, liveAttempt, callEndedAt, snapshot?.activeAttempt, disposition]);

  function handleOutcome(outcome: Outcome) {
    if (outcome === "follow_up") {
      // Presets and an explicit picker both live in the sheet.
      setFollowUpOpen(true);
      return;
    }

    if (outcome === "dnc") {
      Alert.alert(
        "Add to Do Not Call?",
        "This number will be blocked permanently — across every list, and in anything you import later.",
        [
          { text: "Cancel", style: "cancel" },
          { text: "Do Not Call", style: "destructive", onPress: () => disposition("dnc") },
        ],
      );
      return;
    }

    disposition(outcome);
  }

  /* --------------------------------------------------------- countdown --- */

  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      setCountdown(null);
      void placeCall(nextLine);
      return;
    }
    const timer = setTimeout(() => setCountdown((c) => (c === null ? null : c - 1)), 1000);
    return () => clearTimeout(timer);
  }, [countdown, placeCall, nextLine]);

  /* ----------------------------------------------------------- steering -- */

  // Every lead the screen shows joins the trail, which is what gives the back
  // arrow somewhere to go. A lead already on the trail moves the cursor instead
  // of extending it, so stepping back and forward walks the same path.
  useEffect(() => {
    const id = lead?.id;
    if (id === undefined) return;

    setTrail((prev) => {
      if (prev.leadIds[prev.index] === id) return prev;

      const seen = prev.leadIds.indexOf(id);
      if (seen !== -1) return { leadIds: prev.leadIds, index: seen };

      // Landing on a new lead from the middle of the trail makes this the end:
      // whatever was ahead was reached from a lead that is no longer current.
      const leadIds = [...prev.leadIds.slice(0, prev.index + 1), id];
      return { leadIds, index: leadIds.length - 1 };
    });
  }, [lead?.id]);

  /**
   * Put a lead on screen without touching progress — no attempt, no skip.
   *
   * Everything held per-lead is cleared, the pending countdown included: an
   * automatic mode must not fire at whoever the user happened to step on to.
   */
  const showLead = useCallback(
    (leadId: number) => {
      setCurrentLead(sessionId, leadId);
      setLiveAttempt(null);
      setElapsed(0);
      setNote("");
      setCallPhase("idle");
      setNextLine("primary");
      setNextReason(null);
      setAutoOutcome(null);
      setLastCallError(null);
      setCountdown(null);
      haptic(Haptics.ImpactFeedbackStyle.Light);
      refresh();
    },
    [sessionId, refresh, haptic],
  );

  /**
   * A call in flight owns the screen. Its attempt is closed by the disposition
   * bar and nothing else, so stepping away would leave it open and uncounted.
   */
  const canSteer = !liveAttempt && callPhase === "idle";
  const previousLeadId = trail.index > 0 ? trail.leadIds[trail.index - 1] : null;
  const steppedBack = trail.index >= 0 && trail.index < trail.leadIds.length - 1;

  /**
   * Forward walks the trail first, then the queue.
   *
   * Keyed on `session`, which is a fresh row on every refresh, so the queue
   * side is re-read as the session moves — a greyed-out arrow always means
   * there is genuinely nothing ahead.
   */
  const nextLeadId = useMemo(() => {
    if (steppedBack) return trail.leadIds[trail.index + 1];
    if (!session || !canSteer) return null;
    return nextUnvisitedLead(session.id, trail.leadIds)?.id ?? null;
  }, [session, trail, steppedBack, canSteer]);

  /* ------------------------------------------------------------ actions -- */

  function skip() {
    // Recorded before advancing, so the queue walks past this lead rather than
    // offering it again on the next skip.
    if (lead) skipLead(sessionId, lead.id);

    if (liveAttempt) {
      Alert.alert("Discard this call?", "The attempt will not be counted.", [
        { text: "Cancel", style: "cancel" },
        {
          text: "Discard",
          style: "destructive",
          onPress: () => {
            cancelAttempt(liveAttempt.id);
            advance();
          },
        },
      ]);
      return;
    }
    advance();
  }

  function setTemperature(temperature: Temperature) {
    if (!lead) return;
    updateLead(lead.id, { temperature });
    haptic(Haptics.ImpactFeedbackStyle.Light);
    refresh();
  }

  function endSession() {
    Alert.alert("End this session?", "Your progress is saved either way.", [
      { text: "Keep dialing", style: "cancel" },
      {
        text: "End session",
        style: "destructive",
        onPress: () => {
          if (liveAttempt) cancelAttempt(liveAttempt.id);
          setSessionStatus(sessionId, "ended");
          router.back();
        },
      },
    ]);
  }

  function saveNote() {
    if (!lead || !note.trim()) return;
    addNote(lead.id, note.trim());
    setNote("");
    refresh();
  }

  /* ------------------------------------------------------------- render -- */

  if (!snapshot || !session) {
    return (
      <View style={[s.screen, { paddingTop: insets.top }]}>
        <EmptyState
          icon="alert-circle-outline"
          title="Session not found"
          action={<Button label="Go back" onPress={() => router.back()} />}
        />
      </View>
    );
  }

  const attemptNumber = lead ? Math.min(lead.attemptCount + (liveAttempt ? 0 : 1), settings.maxAttempts) : 0;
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

  return (
    <View style={[s.screen, { paddingTop: insets.top }]}>
      {/* Top bar */}
      <View style={s.topBar}>
        {/* Step back through the leads already seen, and forward again. Both are
          * shut off while a call is in flight, since that attempt has to be
          * dispositioned before the screen may move. */}
        <Pressable
          onPress={() => previousLeadId !== null && showLead(previousLeadId)}
          disabled={!canSteer || previousLeadId === null}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Previous lead"
          style={s.iconButton}
        >
          <Ionicons
            name="arrow-back"
            size={22}
            color={canSteer && previousLeadId !== null ? colors.text : colors.textFaint}
          />
        </Pressable>

        <Pressable
          onPress={() => router.back()}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Close the dialer"
          style={s.iconButton}
        >
          <Ionicons name="chevron-down" size={20} color={colors.textMuted} />
        </Pressable>

        <View style={{ flex: 1, marginHorizontal: spacing.xs }}>
          <Body style={{ fontSize: 15, fontWeight: "700" }} numberOfLines={1}>
            {list?.name ?? "Dialing"}
          </Body>
          <Body faint style={{ fontSize: 11 }} numberOfLines={1}>
            Session #{session.id} · {paused ? "Paused" : titleCase(mode)}
            {steppedBack ? " · stepped back" : ""}
          </Body>
        </View>

        <Pressable
          onPress={() => {
            setSessionStatus(sessionId, paused ? "active" : "paused");
            setCountdown(null);
            refresh();
          }}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={paused ? "Resume session" : "Pause session"}
          style={s.iconButton}
        >
          <Ionicons name={paused ? "play" : "pause"} size={20} color={paused ? colors.primary : colors.textMuted} />
        </Pressable>

        <Pressable
          onPress={endSession}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="End session"
          style={s.iconButton}
        >
          <Ionicons name="stop-circle-outline" size={20} color={colors.danger} />
        </Pressable>

        <Pressable
          onPress={() => nextLeadId !== null && showLead(nextLeadId)}
          disabled={!canSteer || nextLeadId === null}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Next lead"
          style={s.iconButton}
        >
          <Ionicons
            name="arrow-forward"
            size={22}
            color={canSteer && nextLeadId !== null ? colors.text : colors.textFaint}
          />
        </Pressable>
      </View>

      {!lead ? (
        <View style={{ flex: 1, justifyContent: "center" }}>
          <EmptyState
            icon="checkmark-done-circle-outline"
            title="This list is finished"
            description={
              snapshot.stats.nextRetryAt
                ? `Every lead has been worked. Some are waiting on their retry delay — the next becomes available ${formatRelative(snapshot.stats.nextRetryAt)}.`
                : "Every eligible lead has been called. Nice work."
            }
            action={
              <View style={{ flexDirection: "row", gap: spacing.sm }}>
                <Button label="Check again" variant="outline" onPress={() => { moveToNextLead(sessionId, true); refresh(); }} />
                <Button label="Done" onPress={() => router.back()} />
              </View>
            }
          />
        </View>
      ) : (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}
          keyboardShouldPersistTaps="handled"
        >
          {/* Falling back to the phone app is deliberate, but silently doing
            * it looks identical to a broken build, so say so where the call
            * is placed. The module list is what tells the two apart. */}
          {/* A hand-off the user chose is a note, not a warning: nothing is
            * wrong, and the yellow was sending people to check their build. */}
          {!callProvider.inApp && settings.dialWith === "phone" ? (
            <View style={s.chosenRouteBanner}>
              <Ionicons name="phone-portrait-outline" size={16} color={colors.textMuted} />
              <Body faint style={{ flex: 1, fontSize: 12 }}>
                Calls go out through the phone&apos;s dialer, so come back here to record each
                outcome. Settings can put them back inside the app.
              </Body>
            </View>
          ) : null}

          {!callProvider.inApp && settings.dialWith !== "phone" ? (
            <Pressable
              onPress={() =>
                Alert.alert(
                  "Calls are leaving the app",
                  `${callProvider.reason}

Native modules loaded: ${callProvider.nativeModuleCount}
Twilio-named modules: ${
                    callProvider.twilioModules.length > 0
                      ? callProvider.twilioModules.join(", ")
                      : "none"
                  }`,
                )
              }
              style={s.providerBanner}
            >
              <Ionicons name="warning-outline" size={16} color={colors.warning} />
              <Body style={{ flex: 1, fontSize: 12, color: colors.warning }}>
                In-app calling is off — calls hand off to the phone app. Tap for details.
              </Body>
            </Pressable>
          ) : null}

          {/* The last thing Twilio refused to do. Stays on screen so a
            * failure in a store build can actually be read, rather than
            * vanishing with the alert. Carries no token or credential. */}
          {lastCallError ? (
            <Pressable
              onPress={() => Alert.alert("Last call failure", lastCallError)}
              style={s.callErrorBanner}
            >
              <Ionicons name="alert-circle-outline" size={16} color={colors.danger} />
              <Body style={{ flex: 1, fontSize: 12, color: colors.danger }} numberOfLines={2}>
                {lastCallError}
              </Body>
            </Pressable>
          ) : null}

          {settings.callDiagnostics ? <CallDiagnosticsPanel /> : null}

          {/* Lead — stays mounted through the whole call */}
          <View style={s.leadPanel}>
            <View style={s.leadHeaderRow}>
              <Title style={{ fontSize: 26, flexShrink: 1 }}>{lead.fullName || "Unnamed lead"}</Title>
              <Pressable onPress={() => router.push(`/lead/${lead.id}`)} hitSlop={10}>
                <Ionicons name="open-outline" size={18} color={colors.textFaint} />
              </Pressable>
            </View>

            {lead.company ? (
              <Body muted style={{ marginTop: 2 }} numberOfLines={1}>
                {lead.company}
              </Body>
            ) : null}

            <Pressable onPress={() => void placeCall("primary")} disabled={paused}>
              <Body style={s.phone}>{lead.phoneDisplay || "No phone number"}</Body>
            </Pressable>

            {lead.phoneSecondaryDisplay ? (
              <Pressable onPress={() => void placeCall("secondary")} disabled={paused} hitSlop={6}>
                <Body muted style={{ fontSize: 14, marginTop: 2, ...type.tabular }}>
                  Alt · {lead.phoneSecondaryDisplay}
                </Body>
              </Pressable>
            ) : null}

            {/* Where they are. Worth having in front of you mid-call, and
              * tapping opens it in the phone's maps app for directions. */}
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
              <Pressable onPress={() => void Linking.openURL(`mailto:${lead.email}`)}>
                <Body muted style={{ fontSize: 14, marginTop: 2 }}>
                  {lead.email}
                </Body>
              </Pressable>
            ) : null}

            <View style={s.metaRow}>
              <StatusBadge status={lead.status} isDnc={lead.isDnc} />
              <PriorityBadge priority={lead.priority} />
              <AttemptBadge count={lead.attemptCount} max={settings.maxAttempts} />
              <Body faint style={{ fontSize: 12 }}>
                Attempt {attemptNumber} of {settings.maxAttempts}
              </Body>
            </View>

            {/* The estimate is always in view; why the queue picked this one,
              * and the working behind the number, fold away behind the arrow
              * so the CALL button stays where the thumb already expects it. */}
            <Pressable
              onPress={() => setPriorityOpen((open) => !open)}
              style={s.pickupRow}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityState={{ expanded: priorityOpen }}
              accessibilityHint="Shows why this lead was picked"
            >
              <Body muted style={{ fontSize: 13, flex: 1 }}>
                Estimated pickup chance
              </Body>
              <Body style={{ fontSize: 13, fontWeight: "700", ...type.tabular }}>
                {/* An excluded lead scores 0 only because it is held out. */}
                {lead.priority.excluded ? "—" : `${lead.priority.score}%`}
              </Body>
              <Ionicons
                name={priorityOpen ? "chevron-up" : "chevron-down"}
                size={16}
                color={colors.textMuted}
              />
            </Pressable>

            {priorityOpen ? (
              <View style={s.pickupDetails}>
                <Body faint style={{ fontSize: 12 }}>
                  {lead.priority.currentOutcome.label}
                  {lead.priority.currentOutcome.source === "comment"
                    ? " from the team notes"
                    : lead.priority.currentOutcome.source === "call"
                      ? " from our call"
                      : ""}
                </Body>
                <Body faint style={{ fontSize: 12 }}>{lead.priority.reason}</Body>
                <PriorityBreakdown priority={lead.priority} />
              </View>
            ) : null}

            {/* Temperature — set mid-conversation, so one tap */}
            <View style={s.tempRow}>
              {TEMPERATURES.map((t) => {
                const active = lead.temperature === t;
                return (
                  <Pressable
                    key={t}
                    onPress={() => setTemperature(t)}
                    style={[
                      s.tempChip,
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
          </View>

          {/* Call control */}
          <View style={s.section}>
            {/* Directly above the button: what anyone has already written on
              * this lead, in full, is worth knowing in the second before
              * dialing — including a note this app cannot interpret. */}
            <CoworkerNotes stored={lead.coworkerNotes} imported={lead.notes} />


            {liveAttempt || callPhase !== "idle" ? (
              <CallProgress
                starting={callPhase === "starting"}
                providerStatus={snapshot?.activeAttempt?.providerStatus}
                answeredAt={snapshot?.activeAttempt?.answeredAt}
                endedAt={callEndedAt}
                errorMessage={snapshot?.activeAttempt?.errorMessage}
                elapsed={elapsed}
                onRedial={() => void placeCall()}
                onHangUp={() => {
                  // The attempt stays open on purpose: the disposition bar
                  // below is what closes it out.
                  void getCallProvider().endCall();
                  setCallPhase("idle");
                  haptic(Haptics.ImpactFeedbackStyle.Medium);
                  refresh();
                }}
              />
            ) : (
              <>
                <Button
                  label={
                    paused
                      ? "Session paused"
                      : nextLine === "secondary"
                        ? "CALL ALT NUMBER"
                        : "CALL"
                  }
                  icon="call"
                  size="xl"
                  fullWidth
                  disabled={paused || !lead.phonePrimary}
                  onPress={() => void placeCall(nextLine)}
                />
                {/* Why this lead is still on screen: the queue only moves on
                  * once the main number and the alternate are both spent. */}
                {nextReason ? (
                  <Body faint style={{ fontSize: 12, marginTop: spacing.sm, textAlign: "center" }}>
                    {nextReason}
                    {nextLine === "secondary" && lead.phoneSecondaryDisplay
                      ? ` · ${lead.phoneSecondaryDisplay}`
                      : ""}
                  </Body>
                ) : null}
              </>
            )}

            {!lead.phonePrimary ? (
              <Body style={{ color: colors.danger, fontSize: 13, marginTop: spacing.sm }}>
                No valid phone number — skip, or fix it on the lead record.
              </Body>
            ) : null}

            {countdown !== null ? (
              <Card style={s.countdownCard}>
                <View style={{ flex: 1 }}>
                  <Body style={{ color: colors.primary, fontWeight: "600" }}>
                    {nextLine === "secondary" ? "Alt number in " : "Next call in "}
                    {countdown}
                  </Body>
                  {autoOutcome ? (
                    <Body faint style={{ fontSize: 11 }}>
                      Recorded {autoOutcome.replace("_", " ")} automatically
                    </Body>
                  ) : null}
                </View>
                <Button label="Now" size="sm" onPress={() => void placeCall(nextLine)} />
                <Button label="Hold" size="sm" variant="ghost" onPress={() => setCountdown(null)} />
              </Card>
            ) : null}

            <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
              <Button label="Skip" icon="play-skip-forward" variant="outline" onPress={skip} style={{ flex: 1 }} />
            </View>
          </View>

          {/* Disposition */}
          <View style={s.section}>
            <Label>Record the result</Label>
            <View style={s.outcomeGrid}>
              {OUTCOME_LIST.map((def) => {
                const tone =
                  def.tone === "positive" ? colors.success : def.tone === "negative" ? colors.danger : colors.textMuted;
                return (
                  <Pressable
                    key={def.value}
                    onPress={() => handleOutcome(def.value)}
                    disabled={!liveAttempt}
                    style={({ pressed }) => [
                      s.outcomeChip,
                      { borderColor: liveAttempt ? tone + "66" : colors.border },
                      pressed && { backgroundColor: colors.surfaceRaised },
                      !liveAttempt && { opacity: 0.35 },
                    ]}
                  >
                    <Body style={{ fontSize: 13, fontWeight: "600", color: liveAttempt ? tone : colors.textFaint }}>
                      {def.label}
                    </Body>
                  </Pressable>
                );
              })}
            </View>
            {!liveAttempt ? (
              <Body faint style={{ fontSize: 12, marginTop: spacing.sm }}>
                Place the call first — the result is what advances the queue.
              </Body>
            ) : null}
          </View>

          {/* Notes */}
          <View style={s.section}>
            <Label>Notes</Label>
            <Input
              value={note}
              onChangeText={setNote}
              placeholder="Type while you talk…"
              multiline
              style={{ minHeight: 76, textAlignVertical: "top", marginTop: spacing.xs }}
            />
            <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
              <Button label="Save note" variant="secondary" size="sm" onPress={saveNote} disabled={!note.trim()} />
              <Body faint style={{ fontSize: 11, flex: 1, alignSelf: "center" }}>
                Notes are also saved with the outcome.
              </Body>
            </View>

            {notes.length > 0 ? (
              <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
                {notes.slice(0, 4).map((n) => (
                  <View key={n.id} style={s.noteRow}>
                    <Body style={{ fontSize: 13 }}>{n.body}</Body>
                    <Body faint style={{ fontSize: 11, marginTop: 2 }}>
                      {formatDateTime(n.createdAt)}
                    </Body>
                  </View>
                ))}
              </View>
            ) : null}
          </View>

          {/* History */}
          <View style={s.section}>
            <Label>Call history</Label>
            {history.length === 0 ? (
              <Body faint style={{ fontSize: 13, marginTop: spacing.xs }}>
                No calls yet — this will be the first attempt.
              </Body>
            ) : (
              <View style={{ marginTop: spacing.sm, gap: spacing.sm }}>
                {history.map((attempt) => (
                  <View key={attempt.id} style={s.historyRow}>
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
          </View>

          {/* Session stats */}
          <View style={s.section}>
            <Label>This session</Label>
            <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
              <Stat label="Calls" value={snapshot.stats.callsMade} />
              <Stat label="Reached" value={snapshot.stats.reached} tone="success" />
              <Stat label="Left" value={snapshot.stats.remaining} />
            </View>
          </View>

          {/* Up next */}
          {snapshot.queue.length > 1 ? (
            <View style={s.section}>
              <Label>Up next</Label>
              <View style={{ marginTop: spacing.sm }}>
                {snapshot.queue
                  .filter((q) => q.id !== lead.id)
                  .slice(0, 5)
                  .map((q, i) => (
                    <View key={q.id} style={s.queueRow}>
                      <Body faint style={{ fontSize: 12, width: 16 }}>
                        {i + 1}
                      </Body>
                      <View style={{ flex: 1 }}>
                        <Body style={{ fontSize: 14 }} numberOfLines={1}>
                          {q.fullName || "Unnamed lead"}
                        </Body>
                        <Body faint style={{ fontSize: 11, ...type.tabular }}>
                          {q.phoneDisplay}
                        </Body>
                      </View>
                      <PriorityBadge priority={q.priority} />
                      <AttemptBadge count={q.attemptCount} max={settings.maxAttempts} />
                    </View>
                  ))}
              </View>
            </View>
          ) : null}
        </ScrollView>
      )}

      <FollowUpModal
        visible={followUpOpen}
        initial={lead?.followUpAt ?? null}
        onCancel={() => setFollowUpOpen(false)}
        onConfirm={(whenSeconds) => {
          setFollowUpOpen(false);
          disposition("follow_up", { followUpAt: whenSeconds });
        }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
  },
  iconButton: { padding: 4 },

  callErrorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.danger,
    backgroundColor: colors.surfaceMuted,
  },
  chosenRouteBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
  providerBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.warning,
    backgroundColor: colors.surfaceMuted,
  },
  leadPanel: {
    padding: spacing.lg,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  leadHeaderRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  addressRow: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: 4 },
  phone: {
    fontSize: 24,
    fontWeight: "700",
    marginTop: spacing.md,
    color: colors.text,
    ...type.tabular,
  },
  metaRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.md, flexWrap: "wrap" },
  pickupRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.md },
  pickupDetails: { gap: spacing.xs, marginTop: spacing.xs },
  tempRow: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.md },
  tempChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
  },

  section: { paddingHorizontal: spacing.lg, paddingTop: spacing.lg },


  countdownCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.sm,
    marginTop: spacing.sm,
    borderColor: colors.primary + "55",
    backgroundColor: colors.primarySoft,
  },

  outcomeGrid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.sm },
  outcomeChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
    borderRadius: radius.md,
    borderWidth: 1,
    backgroundColor: colors.surface,
  },

  noteRow: { backgroundColor: colors.surfaceMuted, borderRadius: radius.md, padding: spacing.sm },

  historyRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  attemptDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.surfaceMuted,
    alignItems: "center",
    justifyContent: "center",
  },

  queueRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
});
