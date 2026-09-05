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

/** Playback stand-in: the ringback module is imported by the call provider. */
export function createAudioPlayer() {
  return {
    loop: false,
    play() {},
    pause() {},
    async seekTo() {},
    remove() {},
  };
}

export async function setAudioModeAsync(): Promise<void> {}
