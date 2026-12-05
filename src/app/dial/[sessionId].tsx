import { Ionicons } from "@expo/vector-icons";
import { ensureCallerIdOrPrompt, promptCallerIdVerification } from "@/lib/callerId/prompt";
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
import { Body, Button, EmptyState, Input } from "@/components/ui";
import { CoworkerNotes } from "@/components/CoworkerNotes";
import { CallActionButton, type CallAction } from "@/components/dialer/CallActionButton";
import { CallTimer, type WaveMode } from "@/components/dialer/CallTimer";
import { CountdownPill } from "@/components/dialer/CountdownPill";
import { DispositionCard } from "@/components/dialer/DispositionCard";
import { LeadCard } from "@/components/dialer/LeadCard";
import { ListProgress } from "@/components/dialer/ListProgress";
import { hud } from "@/components/dialer/surfaces";
import { Pill } from "@/components/Pill";
import { UpNextList } from "@/components/dialer/UpNextList";
import { FollowUpModal } from "@/components/FollowUpModal";
import { callSeconds, deriveCallStatus, statusPill } from "@/lib/dialing/callStatus";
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
import { checkCallAllowed } from "@/lib/entitlements/freeTier";
import { showPaywall, useFreeTier } from "@/lib/entitlements/useFreeTier";
import { useQuery } from "@/lib/use-query";
import {
  cancelAttempt,
  endAttemptUnrecorded,
  hangUpAttempt,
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
import { posthog, posthogLog } from "@/lib/posthog";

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
  // A speaker choice made with the button, tied to the attempt it was made on
  // so every new call starts back at the default from Settings.
  const [speakerChoice, setSpeakerChoice] = useState<{ attemptId: number; on: boolean } | null>(null);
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
  const plan = useFreeTier();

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

  /**
   * The free calls are used up. Nothing more dials on its own: the countdown
   * stops, and an automatic session is paused rather than ended, so it picks
   * up where it was once the user upgrades and taps Resume. No attempt is
   * left open, because this only runs between calls.
   */
  const stopForCallLimit = useCallback(
    (reason: "call_limit" | "list_limit" | "caller_id" = "call_limit") => {
      setCountdown(null);
      setCallPhase("idle");
      if (mode !== "manual") setSessionStatus(sessionId, "paused");
      refresh();
      // The caller ID isn't a plan limit: it goes to verification instead.
      if (reason === "caller_id") promptCallerIdVerification();
      else showPaywall(reason);
    },
    [mode, sessionId, refresh],
  );

  const placeCall = useCallback(
    async (line: "primary" | "secondary" = "primary") => {
      if (dialingRef.current || !lead) return;
      if (!checkCallAllowed().allowed) {
        stopForCallLimit();
        return;
      }
      if (!ensureCallerIdOrPrompt()) {
        stopForCallLimit("caller_id");
        return;
      }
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

      if (!result.ok && (result.code === "call_limit" || result.code === "list_locked")) {
        // A locked list is one made past the free plan's first.
        stopForCallLimit(result.code === "list_locked" ? "list_limit" : "call_limit");
        return;
      }
      if (!result.ok && result.code === "caller_id_unverified") {
        stopForCallLimit("caller_id");
        return;
      }

      if (!result.ok) {
        // The call never started, so nothing may look live. `result.message`
        // now carries Twilio's own code and text.
        setCallPhase("idle");
        // Only a Twilio failure belongs to this press. A refusal from our own
        // rules (attempt limit, Do Not Call) must not borrow the last call's code.
        const failure = result.code.startsWith("twilio_") ? getLastTwilioFailure() : null;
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
      posthog?.capture("call_started", {
        dialing_mode: mode,
        line,
        is_redial: liveAttempt !== null,
        call_provider: callProvider.inApp ? "in_app" : "system_dialer",
      });
      posthogLog.info("dialer call started", {
        dialing_mode: mode,
        line,
        is_redial: liveAttempt !== null,
        call_provider: callProvider.inApp ? "in_app" : "system_dialer",
      });
      setLiveAttempt({ id: started.attempt.id, startedAt: started.attempt.startedAt ?? Math.floor(Date.now() / 1000) });
      setElapsed(0);
      refresh();
    },
    [lead, sessionId, refresh, haptic, liveAttempt, stopForCallLimit, mode, callProvider],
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

    // Fast mode queues the next call; manual waits for a tap.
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
      if (result) {
        const dispositionLogAttributes = {
          outcome,
          duration_seconds: elapsed,
          follow_up_scheduled: Boolean(extra?.followUpAt),
        };
        posthog?.capture("call_disposition_recorded", dispositionLogAttributes);
        posthogLog.info("dialer call disposition recorded", dispositionLogAttributes);
      }
      haptic(Haptics.ImpactFeedbackStyle.Light);

      /**
       * A lead is worked to exhaustion before the queue moves on: the main
       * number up to the attempt limit, then the alternate once, then the next
       * person. The rule lives in `planNextAction`; this only carries it out.
       */
      if (result?.next.kind === "retry") {
        stayOnLead(result.next.line, result.next.reason);
      } else {
        advance();
      }

      // That was the last free call: its outcome is saved, so now the paywall,
      // and no countdown to a call that would only be refused.
      if (!checkCallAllowed().allowed) stopForCallLimit();
    },
    [liveAttempt, note, elapsed, advance, haptic, stayOnLead, stopForCallLimit],
  );

  /**
   * Record the obvious outcome so unattended dialing keeps moving.
   *
   * Fast mode is meant to run without a tap between calls, but the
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
    Alert.alert(
      "End this session?",
      liveAttempt
        ? "The last call has no result yet. It will still count as a call, but without an outcome. Keep dialing to record what happened first."
        : "Your progress is saved either way.",
      [
        { text: "Keep dialing", style: "cancel" },
        {
          text: "End session",
          style: "destructive",
          onPress: () => {
            // Kept and counted, not deleted: the call really went out.
            if (liveAttempt) endAttemptUnrecorded(liveAttempt.id);
            setSessionStatus(sessionId, "ended");
            posthog?.capture("dialing_session_ended", {
              dialing_mode: mode,
              calls_made: snapshot?.stats.callsMade ?? 0,
              remaining_leads: snapshot?.stats.remaining ?? 0,
              had_active_call: liveAttempt !== null,
            });
            router.back();
          },
        },
      ],
    );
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

  /* What the call section shows. Read from the same state as before; nothing here acts. */
  const activeAttempt = snapshot.activeAttempt;
  const inCall = Boolean(liveAttempt) || callPhase !== "idle";
  const callInput = {
    starting: callPhase === "starting",
    providerStatus: activeAttempt?.providerStatus,
    answeredAt: activeAttempt?.answeredAt,
    endedAt: callEndedAt,
    errorMessage: activeAttempt?.errorMessage,
  };
  const call = inCall ? deriveCallStatus(callInput) : null;
  const callOver = call?.phase === "ended" || call?.phase === "failed";
  const pill = statusPill(call, paused);
  const timerSeconds = call ? callSeconds(callInput, call, elapsed) : 0;
  const wave: WaveMode =
    call?.phase === "connected"
      ? "active"
      : call?.phase === "ringing" || call?.phase === "starting" || call?.phase === "reconnecting"
        ? "pulse"
        : "flat";

  /**
   * Whether this lead can be dialed again. On a 1-attempt limit it never can,
   * so a finished call offers Next instead of a Redial that would be refused.
   */
  const redialLine = lead && callOver ? nextLineFor(lead.id) : null;

  /** Leave a finished call with no outcome, counted, and go to the next lead. */
  function moveOn() {
    if (liveAttempt) endAttemptUnrecorded(liveAttempt.id);
    haptic(Haptics.ImpactFeedbackStyle.Light);
    advance();
  }

  function hangUp() {
    // Ends the call and stamps its end time, which stops the timer even when
    // the phone app carried the call and will never report it ending. The
    // attempt stays open on purpose: the disposition card is what closes it out.
    if (liveAttempt) hangUpAttempt(liveAttempt.id);
    else void getCallProvider().endCall();
    setCallPhase("idle");
    haptic(Haptics.ImpactFeedbackStyle.Medium);
    refresh();
  }

  const callAction: {
    action: CallAction;
    label?: string;
    disabled?: boolean;
    accessibilityLabel?: string;
    onPress: () => void;
  } = !inCall
    ? paused
      ? { action: "paused", disabled: true, onPress: () => {} }
      : {
          action: "call",
          label: nextLine === "secondary" ? "Call alt" : "Call",
          disabled: !lead?.phonePrimary,
          onPress: () => void placeCall(nextLine),
        }
    : callPhase === "starting"
      ? { action: "calling", onPress: () => {} }
      : callOver
        ? redialLine
          ? { action: "redial", onPress: () => void placeCall(redialLine) }
          : { action: "next", accessibilityLabel: "Next lead", onPress: moveOn }
        : { action: "hangUp", accessibilityLabel: "Hang up", onPress: hangUp };

  // Speaker only exists where the app carries the audio, and only while the
  // call is live.
  const canUseSpeaker =
    callProvider.inApp && Boolean(liveAttempt) && !callOver && callPhase !== "starting";
  const speakerOn =
    speakerChoice !== null && speakerChoice.attemptId === liveAttempt?.id
      ? speakerChoice.on
      : settings.speakerByDefault;

  function toggleSpeaker() {
    if (!liveAttempt) return;
    const attemptId = liveAttempt.id;
    const next = !speakerOn;
    setSpeakerChoice({ attemptId, on: next });
    haptic(Haptics.ImpactFeedbackStyle.Light);
    void getCallProvider()
      .setSpeaker?.(next)
      .then((ok) => {
        if (!ok) setSpeakerChoice({ attemptId, on: !next });
      });
  }

  const upNext = lead ? snapshot.queue.filter((q) => q.id !== lead.id).slice(0, 5) : [];
  const totalLeads = snapshot.stats.totalLeads;

  return (
    <View style={[s.screen, { paddingTop: insets.top }]}>
      {/* Top bar */}
      <View style={s.topBar}>
        {/* Step back through the leads already seen, and forward again. Both are
          * hidden while a call is open, since that attempt has to be
          * dispositioned before the screen may move. Nothing holds their
          * place, so the close button and Stop session take the edges. */}
        {canSteer ? (
          <Pressable
            onPress={() => previousLeadId !== null && showLead(previousLeadId)}
            disabled={previousLeadId === null}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Previous lead"
            style={s.iconButton}
          >
            <Ionicons name="arrow-back" size={22} color={previousLeadId !== null ? colors.text : colors.textFaint} />
          </Pressable>
        ) : null}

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
          {plan.pro ? null : (
            <Pressable onPress={() => showPaywall("upgrade")} accessibilityRole="button" hitSlop={6}>
              <Body
                style={{ fontSize: 11, color: plan.callsRemaining > 0 ? colors.warning : colors.danger }}
                numberOfLines={1}
              >
                {plan.callsRemaining} of {plan.maxCalls} free calls left
              </Body>
            </Pressable>
          )}
        </View>

        {/* Pausing is gone from here, but a session paused before (or
          * elsewhere) would otherwise have no way back, with Call disabled. */}
        {paused ? (
          <Pill
            label="Resume"
            icon="play"
            tone="accent"
            onPress={() => {
              setSessionStatus(sessionId, "active");
              setCountdown(null);
              refresh();
            }}
            style={s.topPill}
            accessibilityLabel="Resume session"
          />
        ) : null}

        <Pill label="Stop session" tone="danger" onPress={endSession} style={s.topPill} accessibilityLabel="Stop session" />

        {canSteer ? (
          <Pressable
            onPress={() => nextLeadId !== null && showLead(nextLeadId)}
            disabled={nextLeadId === null}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Next lead"
            style={s.iconButton}
          >
            <Ionicons name="arrow-forward" size={22} color={nextLeadId !== null ? colors.text : colors.textFaint} />
          </Pressable>
        ) : null}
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

          <ListProgress
            name={list?.name ?? "Dialing"}
            done={Math.max(0, totalLeads - snapshot.stats.remaining)}
            total={totalLeads}
          />

          {countdown !== null ? (
            <CountdownPill
              seconds={countdown}
              secondary={nextLine === "secondary"}
              autoOutcome={autoOutcome}
              onNow={() => void placeCall(nextLine)}
              onHold={() => setCountdown(null)}
            />
          ) : null}

          {/* Lead — stays mounted through the whole call */}
          <LeadCard
            lead={lead}
            remaining={snapshot.stats.remaining}
            status={pill}
            paused={paused}
            attemptNumber={attemptNumber}
            maxAttempts={settings.maxAttempts}
            addressBlock={addressBlock}
            priorityOpen={priorityOpen}
            onTogglePriority={() => setPriorityOpen((open) => !open)}
            onOpenLead={() => router.push(`/lead/${lead.id}`)}
            onCallPrimary={() => void placeCall("primary")}
            onCallSecondary={() => void placeCall("secondary")}
            onOpenMap={openMap}
            onEmail={() => void Linking.openURL(`mailto:${lead.email}`)}
          >
            <View style={s.callRow}>
              <CallTimer seconds={timerSeconds} wave={wave} />
              {canUseSpeaker ? (
                <Pressable
                  onPress={toggleSpeaker}
                  hitSlop={8}
                  accessibilityRole="switch"
                  accessibilityLabel="Speaker"
                  accessibilityState={{ checked: speakerOn }}
                  style={({ pressed }) => [
                    s.speakerButton,
                    speakerOn && s.speakerButtonOn,
                    pressed && { opacity: 0.6 },
                  ]}
                >
                  <Ionicons
                    name={speakerOn ? "volume-high" : "volume-medium-outline"}
                    size={22}
                    color={speakerOn ? colors.bubbleAccent : colors.textMuted}
                  />
                </Pressable>
              ) : null}
              <CallActionButton {...callAction} />
            </View>

            {/* Why a finished call finished, or what a live one is doing. */}
            {call ? (
              <Body faint style={s.callNote}>
                {callOver ? `${call.label} · ${call.detail}` : call.detail}
              </Body>
            ) : null}

            {/* Why this lead is still on screen: the queue only moves on
              * once the main number and the alternate are both spent. */}
            {!inCall && nextReason ? (
              <Body faint style={s.callNote}>
                {nextReason}
                {nextLine === "secondary" && lead.phoneSecondaryDisplay
                  ? ` · ${lead.phoneSecondaryDisplay}`
                  : ""}
              </Body>
            ) : null}

            {!lead.phonePrimary ? (
              <Body style={{ color: colors.danger, fontSize: 13, marginTop: spacing.sm }}>
                No valid phone number — skip, or fix it on the lead record.
              </Body>
            ) : null}
          </LeadCard>

          {/* The result is what closes the attempt and moves the queue on. */}
          {liveAttempt ? (
            <DispositionCard onOutcome={handleOutcome} onSkip={skip} />
          ) : (
            <Pressable
              onPress={skip}
              style={({ pressed }) => [s.skipPill, pressed && { opacity: 0.7 }]}
              accessibilityRole="button"
              accessibilityLabel="Skip this lead"
            >
              <Ionicons name="play-skip-forward" size={16} color={colors.text} />
              <Body style={s.skipText}>Skip</Body>
            </Pressable>
          )}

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
                      backgroundColor: t === "unclassified" ? colors.hudAvatar : temperatureColor[t],
                      borderColor: "transparent",
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Body
                    style={{
                      fontSize: 12,
                      fontWeight: "700",
                      color: active ? (t === "unclassified" ? colors.text : colors.onAccent) : colors.hudMuted,
                    }}
                  >
                    {t === "unclassified" ? "None" : titleCase(t)}
                  </Body>
                </Pressable>
              );
            })}
          </View>

          {/* Notes — typed while you talk, and saved with the outcome too */}
          <View style={s.section}>
            <Body style={hud.sectionTitle}>Notes</Body>
            <Input
              value={note}
              onChangeText={setNote}
              placeholder="Type while you talk…"
              multiline
              style={s.noteInput}
            />
            <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
              <Button label="Save note" variant="secondary" size="sm" onPress={saveNote} disabled={!note.trim()} />
              <Body style={{ fontSize: 11, flex: 1, alignSelf: "center", color: colors.hudMuted }}>
                Notes are also saved with the outcome.
              </Body>
            </View>

            {notes.length > 0 ? (
              <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
                {notes.slice(0, 4).map((n) => (
                  <View key={n.id} style={hud.quietCard}>
                    <Body style={{ fontSize: 13 }}>{n.body}</Body>
                    <Body style={s.meta}>{formatDateTime(n.createdAt)}</Body>
                  </View>
                ))}
              </View>
            ) : null}
          </View>

          {upNext.length > 0 ? <UpNextList leads={upNext} canSteer={canSteer} onPick={showLead} /> : null}

          {/* What anyone has already written on this lead, in full. */}
          <View style={[hud.quietCard, s.block, { marginTop: spacing.xl }]}>
            <CoworkerNotes stored={lead.coworkerNotes} imported={lead.notes} />
          </View>

          {/* History */}
          <View style={s.section}>
            <Body style={hud.sectionTitle}>Call history</Body>
            {history.length === 0 ? (
              <Body style={[s.meta, { fontSize: 13, marginTop: spacing.sm }]}>
                No calls yet — this will be the first attempt.
              </Body>
            ) : (
              <View style={[hud.quietCard, { marginTop: spacing.md, gap: spacing.md }]}>
                {history.map((attempt) => (
                  <View key={attempt.id} style={s.historyRow}>
                    <View style={s.attemptDot}>
                      <Body style={{ fontSize: 11, fontWeight: "700", color: colors.hudMuted }}>
                        {attempt.attemptNumber}
                      </Body>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Body style={{ fontSize: 14 }}>
                        {attempt.outcome
                          ? (OUTCOME_LIST.find((o) => o.value === attempt.outcome)?.label ?? attempt.outcome)
                          : "No result recorded"}
                      </Body>
                      <Body style={s.meta}>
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
            <Body style={hud.sectionTitle}>This session</Body>
            <View style={s.statRow}>
              {[
                { label: "Calls", value: snapshot.stats.callsMade, tint: colors.text },
                { label: "Reached", value: snapshot.stats.reached, tint: colors.bubbleAccent },
                { label: "Left", value: snapshot.stats.remaining, tint: colors.text },
              ].map((stat) => (
                <View key={stat.label} style={[hud.quietCard, s.statTile]}>
                  <Body style={[s.statValue, { color: stat.tint }]}>{stat.value.toLocaleString()}</Body>
                  <Body style={s.statLabel}>{stat.label.toUpperCase()}</Body>
                </View>
              ))}
            </View>
          </View>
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
  screen: { flex: 1, backgroundColor: colors.hudBackground },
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
  topPill: { height: 32, borderRadius: 16, paddingHorizontal: 12 },

  callErrorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.danger,
    backgroundColor: colors.hudCard,
  },
  chosenRouteBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.hudBorder,
    backgroundColor: colors.hudCard,
  },
  providerBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.warningRing,
    backgroundColor: colors.hudCard,
  },

  callRow: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  speakerButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colors.hudBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  speakerButtonOn: { borderColor: colors.accentRing, backgroundColor: colors.keyGhostFill },
  callNote: { fontSize: 12, marginTop: spacing.sm, color: colors.textFaint },

  skipPill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    height: 44,
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.hudLightBorder,
  },
  skipText: { fontSize: 15, fontWeight: "600" },

  tempRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginHorizontal: spacing.lg, marginTop: spacing.lg },
  tempChip: {
    paddingHorizontal: 12,
    height: 30,
    justifyContent: "center",
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.hudBorder,
    backgroundColor: colors.hudCard,
  },

  block: { marginHorizontal: spacing.lg, marginTop: spacing.md, paddingBottom: 2 },
  section: { paddingHorizontal: spacing.lg, paddingTop: spacing.xl },

  noteInput: {
    minHeight: 76,
    textAlignVertical: "top",
    marginTop: spacing.md,
    backgroundColor: colors.hudCard,
    borderColor: colors.hudBorder,
    borderRadius: 14,
  },
  meta: { fontSize: 11, marginTop: 2, color: colors.hudMuted },

  historyRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  attemptDot: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.hudAvatar,
    alignItems: "center",
    justifyContent: "center",
  },

  statRow: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.md },
  statTile: { flex: 1, alignItems: "center" },
  statValue: { fontSize: 24, fontWeight: "800", ...type.tabular },
  statLabel: { fontSize: 11, fontWeight: "700", letterSpacing: 1.5, color: colors.hudMuted, marginTop: 2 },
});
