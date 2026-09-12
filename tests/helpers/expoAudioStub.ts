/**
 * Node stand-in for expo-audio's permission API.
 *
 * The Twilio provider refuses to place a call without the microphone, so tests
 * need to drive all three real answers: already granted, granted on asking, and
 * refused for good.
 */

type Permission = { granted: boolean; canAskAgain: boolean };

let current: Permission = { granted: true, canAskAgain: true };
let grantOnRequest = true;
export let requestCount = 0;

export function setMicrophonePermission(next: Permission, grantWhenAsked = true) {
  current = next;
  grantOnRequest = grantWhenAsked;
  requestCount = 0;
}

export async function getRecordingPermissionsAsync(): Promise<Permission> {
  return current;
}

export async function requestRecordingPermissionsAsync(): Promise<Permission> {
  requestCount += 1;
  if (grantOnRequest) current = { granted: true, canAskAgain: true };
  return current;
}

/**
 * Playback stand-in for the ringback.
 *
 * The ringback shares one audio session with the live call, so what is
 * recorded here is what the app asks of that session: the mode it configures,
 * and the options the player is built with. Getting either wrong takes the
 * call's audio out, which is the one thing no device can be relied on to
 * reveal in a test.
 */
type AudioModeCall = {
  allowsRecording?: boolean;
  shouldRouteThroughEarpiece?: boolean;
  playsInSilentMode?: boolean;
  interruptionMode?: string;
};

type FakePlayer = {
  loop: boolean;
  options: { keepAudioSessionActive?: boolean } | undefined;
  events: string[];
  play(): void;
  pause(): void;
  seekTo(): Promise<void>;
  remove(): void;
};

export const audioModeCalls: AudioModeCall[] = [];
export const audioPlayers: FakePlayer[] = [];

export function createAudioPlayer(
  _source?: unknown,
  options?: { keepAudioSessionActive?: boolean },
): FakePlayer {
  const player: FakePlayer = {
    loop: false,
    options,
    events: [],
    play() {
      player.events.push("play");
    },
    pause() {
      player.events.push("pause");
    },
    async seekTo() {
      player.events.push("seekTo");
    },
    remove() {
      player.events.push("remove");
    },
  };
  audioPlayers.push(player);
  return player;
}

export async function setAudioModeAsync(mode: AudioModeCall): Promise<void> {
  audioModeCalls.push(mode);
}

/**
 * Playlist stand-in for the rap ringback.
 *
 * The sources and the loop mode are what make it a playlist rather than four
 * separate sounds, so both are recorded: `loop: "all"` is the difference
 * between running one track into the next forever and stopping after the
 * fourth.
 */
type FakePlaylist = {
  sources: unknown[];
  loop: string | undefined;
  events: string[];
  play(): void;
  pause(): void;
  skipTo(index: number): void;
  seekTo(): Promise<void>;
  destroy(): void;
};

export const audioPlaylists: FakePlaylist[] = [];

export function createAudioPlaylist(options?: { sources?: unknown[]; loop?: string }) {
  const playlist: FakePlaylist = {
    sources: options?.sources ?? [],
    loop: options?.loop,
    events: [],
    play() {
      playlist.events.push("play");
    },
    pause() {
      playlist.events.push("pause");
    },
    skipTo(index: number) {
      playlist.events.push(`skipTo:${index}`);
    },
    async seekTo() {
      playlist.events.push("seekTo");
    },
    destroy() {
      playlist.events.push("destroy");
    },
  };
  audioPlaylists.push(playlist);
  return playlist;
}
