import { describe, expect, it, vi } from "vitest";

/**
 * The ringback and the call share one audio session.
 *
 * `setAudioModeAsync` reconfigures the session for the whole process — the
 * same session the live Twilio call is running on — and pausing a player can
 * deactivate it outright. Both were doing exactly that: the session was set to
 * a playback-only category with no input route, and the pause at pickup tore
 * it down under a call that was still using it. The call stayed up with its
 * audio gone, which is why a voicemail greeting or an IVR menu was audible for
 * a second or two and then silent.
 *
 * None of this is visible from the call's own state, so it is pinned here.
 */

type AudioSpies = {
  audioPlaylists: { sources: string[]; loop?: string; events: string[] }[];
  audioModeCalls: {
    allowsRecording?: boolean;
    shouldRouteThroughEarpiece?: boolean;
    playsInSilentMode?: boolean;
    interruptionMode?: string;
  }[];
  audioPlayers: { options?: { keepAudioSessionActive?: boolean }; events: string[]; loop: boolean }[];
};

/** A fresh module each time, since the player is module state. */
async function loadRingback() {
  vi.resetModules();
  const ringback = await import("@/lib/calling/ringtone");
  const spies = (await import("expo-audio")) as unknown as AudioSpies;
  return { ...ringback, spies };
}

describe("the audio session a ringback leaves behind", () => {
  it("keeps the session recording-capable, so the call keeps its microphone", async () => {
    const { startRingback, spies } = await loadRingback();
    await startRingback();

    // allowsRecording is what picks the category: true is `.playAndRecord`,
    // false is `.playback` — and `.playback` has no input route at all.
    expect(spies.audioModeCalls[0]?.allowsRecording).toBe(true);
  });

  it("keeps the call in the earpiece rather than the loudspeaker", async () => {
    const { startRingback, spies } = await loadRingback();
    await startRingback();

    // Leaving this false adds `.defaultToSpeaker` once recording is allowed,
    // which would move a live call onto the speaker mid-dial.
    expect(spies.audioModeCalls[0]?.shouldRouteThroughEarpiece).toBe(true);
  });

  it("claims no exclusive focus, so it never interrupts the call for the route", async () => {
    const { startRingback, spies } = await loadRingback();
    await startRingback();

    expect(spies.audioModeCalls[0]?.interruptionMode).toBe("mixWithOthers");
    expect(spies.audioModeCalls[0]?.playsInSilentMode).toBe(true);
  });

  it("builds the player so that stopping it cannot deactivate the session", async () => {
    const { startRingback, spies } = await loadRingback();
    await startRingback();

    // The one that matters: without it, expo-audio deactivates the shared
    // session when this player pauses — and the pause lands at pickup, on a
    // session the call is still using.
    expect(spies.audioPlayers).toHaveLength(1);
    expect(spies.audioPlayers[0]?.options?.keepAudioSessionActive).toBe(true);
    expect(spies.audioPlayers[0]?.loop).toBe(true);
  });

  it("stops by pausing, and leaves the session to the call that owns it", async () => {
    const { startRingback, stopRingback, spies } = await loadRingback();
    await startRingback();
    stopRingback();

    expect(spies.audioPlayers[0]?.events).toEqual(["seekTo", "play", "pause"]);
    // Only the call may decide the session is finished with.
    expect(spies.audioPlayers[0]?.events).not.toContain("remove");
  });

  it("re-applies the mode on every call, not once per process", async () => {
    const { startRingback, stopRingback, spies } = await loadRingback();
    await startRingback();
    stopRingback();
    await startRingback();

    // The call reconfigures the session as it comes up, so the fifth call of a
    // dialing session needs asking for just as much as the first.
    expect(spies.audioModeCalls).toHaveLength(2);
    expect(spies.audioModeCalls.every((mode) => mode.allowsRecording === true)).toBe(true);
    // One player, reused, and restarted from the top.
    expect(spies.audioPlayers).toHaveLength(1);
    expect(spies.audioPlayers[0]?.events).toEqual(["seekTo", "play", "pause", "seekTo", "play"]);
  });

  it("survives an audio session that refuses to be configured", async () => {
    vi.resetModules();
    const audio = await import("expo-audio");
    vi.spyOn(audio, "setAudioModeAsync").mockRejectedValueOnce(new Error("session busy"));
    const { startRingback } = await import("@/lib/calling/ringtone");

    // A ringback is a nicety; nothing here may take a call down with it.
    await expect(startRingback()).resolves.toBeUndefined();
    const spies = audio as unknown as AudioSpies;
    expect(spies.audioPlayers[0]?.events).toEqual(["seekTo", "play"]);
  });
});

describe("choosing what plays while the phone rings", () => {
  it("plays the ring tone by default", async () => {
    const { startRingback, spies } = await loadRingback();
    await startRingback();

    expect(spies.audioPlayers[0]?.events).toContain("play");
    expect(spies.audioPlaylists).toHaveLength(0);
  });

  it("plays the rap folder as one playlist, in order", async () => {
    const { startRingback, spies } = await loadRingback();
    await startRingback("rap");

    expect(spies.audioPlaylists).toHaveLength(1);
    expect(spies.audioPlaylists[0]?.sources).toEqual([
      "bounce.mp3",
      "double_date.mp3",
      "servin.mp3",
      "winner.mp3",
    ]);
    // The ring player is never even built for a rap call.
    expect(spies.audioPlayers).toHaveLength(0);
  });

  it("runs one track into the next and starts over at the end", async () => {
    const { startRingback, spies } = await loadRingback();
    await startRingback("rap");

    // `all` is the whole difference between a playlist and four sounds: the
    // tracks advance on their own, and the last one wraps to the first.
    expect(spies.audioPlaylists[0]?.loop).toBe("all");
    expect(spies.audioPlaylists[0]?.events).toContain("play");
  });

  it("opens every call at the first track rather than mid-verse", async () => {
    const { startRingback, stopRingback, spies } = await loadRingback();
    await startRingback("rap");
    stopRingback();
    await startRingback("rap");

    const playlist = spies.audioPlaylists[0];
    // One playlist, reused, rewound each time.
    expect(spies.audioPlaylists).toHaveLength(1);
    expect(playlist?.events).toEqual([
      "skipTo:0",
      "seekTo",
      "play",
      "pause",
      "skipTo:0",
      "seekTo",
      "play",
    ]);
  });

  it("keeps the call-safe audio session whichever sound is chosen", async () => {
    const { startRingback, spies } = await loadRingback();
    await startRingback("rap");

    // The rap path must not reopen the hole the ring path had: a session
    // without recording takes the live call's audio with it.
    expect(spies.audioModeCalls[0]?.allowsRecording).toBe(true);
    expect(spies.audioModeCalls[0]?.shouldRouteThroughEarpiece).toBe(true);
  });

  it("stops whichever source is playing, and destroys neither", async () => {
    const { startRingback, stopRingback, spies } = await loadRingback();
    await startRingback("rap");
    stopRingback();

    expect(spies.audioPlaylists[0]?.events).toContain("pause");
    // Destroying would hand the audio session back mid-call — the same bug the
    // ring player had, by another route.
    expect(spies.audioPlaylists[0]?.events).not.toContain("destroy");
  });
});

describe("switching sound mid-ring", () => {
  it("swaps what is playing there and then", async () => {
    const { startRingback, switchRingback, spies } = await loadRingback();
    await startRingback("ring");
    await switchRingback("rap");

    // The tone stops, the playlist takes over — no two sounds at once.
    expect(spies.audioPlayers[0]?.events).toEqual(["seekTo", "play", "pause"]);
    expect(spies.audioPlaylists[0]?.events).toEqual(["skipTo:0", "seekTo", "play"]);
  });

  it("starts nothing when the line is quiet", async () => {
    const { switchRingback, spies } = await loadRingback();
    await switchRingback("rap");

    // Between calls this is a setting, not a command: nobody wants rap out of
    // a phone in their hand as confirmation that a button worked.
    expect(spies.audioPlaylists).toHaveLength(0);
    expect(spies.audioPlayers).toHaveLength(0);
  });

  it("leaves a sound alone when it is already the chosen one", async () => {
    const { startRingback, switchRingback, spies } = await loadRingback();
    await startRingback("rap");
    await switchRingback("rap");

    // No restart, so a stray press does not cut the track back to the start.
    expect(spies.audioPlaylists[0]?.events).toEqual(["skipTo:0", "seekTo", "play"]);
  });

  it("does not resume anything after the ringback has been stopped", async () => {
    const { startRingback, stopRingback, switchRingback, spies } = await loadRingback();
    await startRingback("ring");
    stopRingback();
    await switchRingback("rap");

    // Picked once the far end had answered: the call owns the audio now.
    expect(spies.audioPlaylists).toHaveLength(0);
  });
});
