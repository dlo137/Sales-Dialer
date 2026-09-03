/**
 * Minimal react-native stand-in for Node tests.
 *
 * The services under test are pure database logic; only the dialer hand-off
 * touches the platform. Stubbing `Linking` keeps `calls.ts` importable off-device
 * so the attempt-counting and disposition rules can be tested directly.
 *
 * `NativeModules` is deliberately empty: that is what makes provider selection
 * resolve to the device dialer in tests, exactly as it does in Expo Go. Tests
 * that need the Twilio path mock the provider rather than the native module.
 */
export const Linking = {
  canOpenURL: async () => true,
  openURL: async () => undefined,
};

export const Platform = { OS: "ios" as const, select: (o: Record<string, unknown>) => o.ios };

export const NativeModules: Record<string, unknown> = {};

export class NativeEventEmitter {
  addListener() {
    return { remove() {} };
  }
  removeAllListeners() {}
}
