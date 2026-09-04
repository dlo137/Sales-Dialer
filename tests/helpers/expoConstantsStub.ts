/**
 * Node stand-in for expo-constants.
 *
 * Provider selection asks whether the app is running in Expo Go, which is the
 * one thing that decides whether a `tel:` fallback is allowed. Tests flip this
 * to reproduce both builds without a device.
 */

export const ExecutionEnvironment = {
  Bare: "bare",
  Standalone: "standalone",
  StoreClient: "storeClient",
} as const;

type Environment = (typeof ExecutionEnvironment)[keyof typeof ExecutionEnvironment];

const constants: { executionEnvironment: Environment } = {
  // Expo Go by default, matching the empty NativeModules registry the
  // react-native stub ships: together they are the environment the existing
  // service tests were written against, where the device provider is allowed.
  // Tests about the store-build policy call pretendNativeBuild() themselves.
  executionEnvironment: ExecutionEnvironment.StoreClient,
};

export function pretendExpoGo() {
  constants.executionEnvironment = ExecutionEnvironment.StoreClient;
}

export function pretendNativeBuild() {
  constants.executionEnvironment = ExecutionEnvironment.Standalone;
}

export default constants;
