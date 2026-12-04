import {
  createAudioPlayer,
  createAudioPlaylist,
  setAudioModeAsync,
  type AudioPlayer,
  type AudioPlaylist,
} from "expo-audio";
import { getSettings, type RingbackSound } from "@/services/settings";

/**
 * What the caller hears while waiting for someone to pick up.
 *
 * Played by the app rather than left to the carrier: plenty of carriers send no
 * early media at all, so waiting sounded exactly like a broken call. The
 * choices are short looping tones — the original ring, three countries' real
 * ringback cadences, and a few gentler sounds — synthesized by
 * scripts/generate-ringback-tones.mjs, so they add no library and little size.
 * (The old rap playlist is still played if asked for, but is off the menu.)
 *
 * It lives here rather than on the dialer because it belongs to the call, not
 * to a screen — walking to another tab mid-call must not silence it. Each
 * source is built once and reused, so a dialing session does not build a new
 * one per call.
 *
 * Everything here shares one audio session with the live Twilio call, so every
 * setting below is chosen for what it does to the *call*, not to the sound.
 *
 * Every failure is swallowed. A missing ringback is a worse call, not a failed
 * one, and must never be the reason a call cannot be placed.
 */

export type { RingbackSound };

/** How the dropdown on the dialer names each choice. */
export const RINGBACK_LABELS: Record<RingbackSound, string> = {
  ring: "Ring tone",
  us_ring: "US ring",
  uk_ring: "UK ring",
  euro_ring: "European ring",
  soft_pulse: "Soft pulse",
  chime: "Chime",
  marimba: "Marimba",
  rap: "Rap playlist",
};

/** One looping player per tone, built the first time that tone is used. */
const tonePlayers = new Map<RingbackSound, AudioPlayer>();
let rapPlaylist: AudioPlaylist | null = null;

/** Which source is sounding right now, or null when the line is quiet. */
let sounding: RingbackSound | null = null;

/**
 * Audio mode for a ringback that plays inside a live call.
 *
 * `setAudioModeAsync` reconfigures the one audio session the whole process
 * shares — the session the Twilio call is running on — so the only settings
 * safe here are ones a call can live with:
 *
 *   - `allowsRecording` is what picks the session category: true gives
 *     `.playAndRecord`, false gives `.playback`. It defaults to false, and
 *     that default was silencing calls — `.playback` carries no input route at
 *     all, so asking for it pulled the microphone out from under a call that
 *     was already up.
 *   - `shouldRouteThroughEarpiece` is not about the sound either. On iOS,
 *     leaving it false adds `.defaultToSpeaker`, which throws a live call onto
 *     the loudspeaker. On Android it is worse and unconditional: false sets
 *     the audio manager to `MODE_NORMAL` with the speakerphone on, dropping
 *     the call out of the communication mode it needs. A call belongs in the
 *     earpiece on both.
 *   - `mixWithOthers` claims no exclusive focus, so the ringback shares the
 *     route instead of interrupting the call to take it. It also keeps the
 *     session options non-empty, which is what makes expo-audio set the
 *     category without resetting the mode — Twilio's `.voiceChat` mode, and
 *     with it the echo cancellation, survives. It is only right while
 *     something is sharing the route: see `CALL_OWNS_AUDIO_MODE` and
 *     `claimCallAudio`, which take it back off once the call is actually live.
 *   - `playsInSilentMode` keeps the ringback audible with the ringer switch
 *     off, which is how a phone in a pocket usually is.
 *
 * The microphone is already granted by this point: the provider's preflight
 * asks for it before the call is placed, so nothing here raises a prompt.
 */
const RINGBACK_AUDIO_MODE = {
  allowsRecording: true,
  shouldRouteThroughEarpiece: true,
  playsInSilentMode: true,
  interruptionMode: "mixWithOthers",
} as const;

/**
 * The session claimed by the call once it is actually live.
 *
 * `mixWithOthers` is right while the ringback is sharing the route, and wrong
 * once it stops mattering. A mixing session is not the exclusive one iOS gives
 * a voice call: it stays in the media volume domain, so the person on the
 * other end comes through quietly and the volume buttons move the wrong
 * volume. `doNotMix` gives the call the session to itself — `.playAndRecord`
 * with nothing but the Bluetooth option — which is what puts the call back in
 * the call volume domain where the hardware buttons reach it.
 *
 * Everything else stays as it was. Recording keeps the microphone in the
 * session, the earpiece keeps `.defaultToSpeaker` out of it, and the options
 * are still non-empty, which is what stops expo-audio from resetting the mode
 * and taking Twilio's `.voiceChat` echo cancellation with it.
 */
const CALL_OWNS_AUDIO_MODE = {
  allowsRecording: true,
  shouldRouteThroughEarpiece: true,
  playsInSilentMode: true,
  interruptionMode: "doNotMix",
} as const;

/**
 * The asset for each looping tone. Listed rather than built from the name: the
 * bundler resolves every asset at build time, so each one needs a literal
 * `require`. Required lazily, inside the function: the Node test runner would
 * otherwise try to parse the audio as source just for importing this file.
 */
function toneSource(sound: Exclude<RingbackSound, "rap">): number {
  switch (sound) {
    case "us_ring":
      return require("../../../assets/sound/tones/us_ring.wav");
    case "uk_ring":
      return require("../../../assets/sound/tones/uk_ring.wav");
    case "euro_ring":
      return require("../../../assets/sound/tones/euro_ring.wav");
    case "soft_pulse":
      return require("../../../assets/sound/tones/soft_pulse.wav");
    case "chime":
      return require("../../../assets/sound/tones/chime.wav");
    case "marimba":
      return require("../../../assets/sound/tones/marimba.wav");
    case "ring":
    default:
      return require("../../../assets/sound/ring.mp3");
  }
}

function ensureTonePlayer(sound: Exclude<RingbackSound, "rap">): AudioPlayer | null {
  const existing = tonePlayers.get(sound);
  if (existing) return existing;
  try {
    const source = toneSource(sound);

    /**
     * `keepAudioSessionActive` is the whole reason a call survives its own
     * ringback.
     *
     * Without it, pausing this player deactivates the shared audio session —
     * and the pause happens the instant the far end picks up, on a session the
     * call is still using. The call stayed connected with its audio torn out:
     * a second or two of whoever answered, then silence. Voicemail greetings
     * and IVR menus made it plain, because they talk from the moment they
     * answer; a person just sounded like they had hung up.
     *
     * Nothing here deactivates the session afterwards. The call owns it and
     * outlives the ringback, so tearing it down is the call's business — this
     * only ever borrows it to play a tone.
     */
    const player = createAudioPlayer(source, { keepAudioSessionActive: true });
    player.loop = true;
    tonePlayers.set(sound, player);
    return player;
  } catch {
    return null;
  }
}

function ensureRapPlaylist(): AudioPlaylist | null {
  if (rapPlaylist) return rapPlaylist;
  try {
    /**
     * Listed rather than read off the folder: the bundler resolves every asset
     * at build time, so there is no directory to enumerate on the device. A
     * track added to assets/sound/rap needs a line here to ship with the app.
     *
     * The order is the order they play in.
     */
    const sources = [
      require("../../../assets/sound/rap/bounce.mp3"),
      require("../../../assets/sound/rap/double_date.mp3"),
      require("../../../assets/sound/rap/servin.mp3"),
      require("../../../assets/sound/rap/winner.mp3"),
    ];

    /**
     * `loop: "all"` is what makes this a playlist rather than four separate
     * sounds: each track runs into the next, and the last one wraps back to
     * the first, so a long wait never lands in silence.
     *
     * A playlist takes no `keepAudioSessionActive`, and does not need one:
     * unlike a player, pausing it never deactivates the shared session, so it
     * cannot take a live call's audio down with it.
     */
    rapPlaylist = createAudioPlaylist({ sources, loop: "all" });
    return rapPlaylist;
  } catch {
    return null;
  }
}

async function soundTone(sound: Exclude<RingbackSound, "rap">): Promise<void> {
  const audio = ensureTonePlayer(sound);
  if (!audio) return;

  // Always from the top: a second call in a session would otherwise resume
  // wherever the previous one was stopped.
  await audio.seekTo(0);
  audio.play();
}

async function soundRap(): Promise<void> {
  const playlist = ensureRapPlaylist();
  if (!playlist) return;

  // Back to the first track for each call, so every wait opens the same way
  // rather than picking up mid-verse from the last one.
  playlist.skipTo(0);
  await playlist.seekTo(0);
  playlist.play();
}

export async function startRingback(
  sound: RingbackSound = getSettings().ringbackSound,
): Promise<void> {
  // Applied per call rather than once per process: the call reconfigures the
  // session as it comes up, so how the session was left by the first call of a
  // dialing session says nothing about the fifth — and a configure that failed
  // once would otherwise never be retried.
  try {
    await setAudioModeAsync(RINGBACK_AUDIO_MODE);
  } catch {
    // Playing on whatever session the call already has beats not playing; a
    // thrown error mid-dial is neither.
  }

  try {
    if (sound === "rap") await soundRap();
    else await soundTone(sound);
    sounding = sound;
  } catch {
    // Silence is survivable; a thrown error mid-dial is not.
  }
}

/**
 * Stop the ringback, leaving the call's audio session alone.
 *
 * Safe to call repeatedly, and safe to call mid-call: the lifecycle reports
 * several endings for one call and every one of them stops the ringback, and
 * the earliest of them — answering — happens while the call still needs the
 * session this player is sharing.
 *
 * Every source is stopped, not just the one believed to be sounding, so a
 * choice changed at an awkward moment cannot leave one of them playing over a
 * live call.
 */
export function stopRingback(): void {
  sounding = null;
  for (const player of tonePlayers.values()) {
    try {
      player.pause();
    } catch {
      // Nothing to do — the call is what matters.
    }
  }
  try {
    rapPlaylist?.pause();
  } catch {
    // Same: the call is what matters.
  }
}

/**
 * Claim the audio session for the call, exclusively, now that it is live.
 *
 * Deliberately separate from `stopRingback`: that function runs from every
 * ending the SDK reports for a call — ringing that never connects, a
 * connect failure, a hangup — and most of those have no live call left to own
 * the session. Reconfiguring the session for all of them left it grabbed,
 * recording-capable and exclusive, on the process's shared session with
 * nothing actually using it. This runs from exactly one place: the call
 * actually connecting.
 *
 * Not awaited by callers: this runs from the SDK's own call events, which
 * cannot be kept waiting, and a session that stays as it was is a quiet call
 * rather than a broken one.
 */
export function claimCallAudio(): void {
  stopRingback();
  void setAudioModeAsync(CALL_OWNS_AUDIO_MODE).catch(() => {});
}

/**
 * Change what is playing, for a choice made mid-call.
 *
 * Only acts while the ringback is actually sounding — someone picking a
 * soundtrack between calls has changed a setting, and starting a ring tone in
 * their hand to announce it would be a surprise, not feedback. The next call
 * reads the setting and opens with it.
 */
export async function switchRingback(sound: RingbackSound): Promise<void> {
  if (sounding === null || sounding === sound) return;
  stopRingback();
  await startRingback(sound);
}
