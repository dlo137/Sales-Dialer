import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from "expo-audio";

/**
 * The ringback the caller hears while waiting for someone to pick up.
 *
 * Played by the app rather than left to the carrier: plenty of carriers send no
 * early media at all, so waiting sounded exactly like a broken call.
 *
 * It lives here rather than on the dialer because it belongs to the call, not
 * to a screen — walking to another tab mid-call must not silence it. The player
 * is created once and reused, so a dialing session does not build a new one per
 * call.
 *
 * Every failure is swallowed. A missing ringback is a worse call, not a failed
 * one, and must never be the reason a call cannot be placed.
 */

let player: AudioPlayer | null = null;
let configured = false;

function ensurePlayer(): AudioPlayer | null {
  if (player) return player;
  try {
    // Required here rather than at module scope: the bundler resolves the mp3
    // to an asset, but the Node test runner would try to parse it as source
    // just for importing this file.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const source = require("../../../assets/sound/ring.mp3");
    player = createAudioPlayer(source);
    player.loop = true;
    return player;
  } catch {
    return null;
  }
}

export async function startRingback(): Promise<void> {
  const audio = ensurePlayer();
  if (!audio) return;

  try {
    if (!configured) {
      // `mixWithOthers` matters: the Twilio call already owns the audio
      // session, and asking for exclusive focus here would fight it for the
      // route. `playsInSilentMode` keeps the ringback audible with the ringer
      // switch off, which is how a phone in a pocket usually is.
      await setAudioModeAsync({ playsInSilentMode: true, interruptionMode: "mixWithOthers" });
      configured = true;
    }

    // Always from the top: a second call in a session would otherwise resume
    // wherever the previous one was stopped.
    await audio.seekTo(0);
    audio.play();
  } catch {
    // Silence is survivable; a thrown error mid-dial is not.
  }
}

export function stopRingback(): void {
  try {
    player?.pause();
  } catch {
    // Nothing to do — the call is what matters.
  }
}
