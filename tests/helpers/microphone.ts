import * as audio from "expo-audio";

/**
 * The microphone stub, reached the same way the app reaches it.
 *
 * Importing the stub file by its path gives a *different* module instance from
 * the one the aliased `expo-audio` import resolves to, so anything set on it
 * would be invisible to the code under test. Going through the specifier keeps
 * both on the one instance.
 */
type MicrophoneControl = {
  setMicrophonePermission(
    permission: { granted: boolean; canAskAgain: boolean },
    grantWhenAsked?: boolean,
  ): void;
  readonly requestCount: number;
};

export const microphone = audio as unknown as MicrophoneControl;
