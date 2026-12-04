import { defineConfig } from "vitest/config";
import path from "node:path";

/**
 * The rules, phone handling and import parsing are plain TypeScript with no
 * React Native imports, so they are tested off-device in Node — fast, and the
 * same code that ships in the app.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Assets are `require`d the way Metro resolves them, which Node cannot do
    // on its own — without this the ringback's own asset require throws.
    setupFiles: ["tests/helpers/assetRegistry.ts", "tests/helpers/freeTierSetup.ts"],
  },
  resolve: {
    alias: [
      // expo-sqlite is native; off-device the same schema runs on better-sqlite3.
      { find: /^@\/db$/, replacement: path.resolve(process.cwd(), "tests/helpers/testDb.ts") },
      // React Native's source is Flow, which Node cannot parse.
      { find: /^react-native$/, replacement: path.resolve(process.cwd(), "tests/helpers/reactNativeStub.ts") },
      // expo-constants is native; off-device the execution environment is faked
      // so both the Expo Go and store-build policies can be tested.
      { find: /^expo-constants$/, replacement: path.resolve(process.cwd(), "tests/helpers/expoConstantsStub.ts") },
      // expo-audio is native; the microphone answer is faked so the provider's
      // permission gate can be driven through all three real outcomes.
      { find: /^expo-audio$/, replacement: path.resolve(process.cwd(), "tests/helpers/expoAudioStub.ts") },
      // expo-secure-store is native; off-device the Keychain is a Map.
      { find: /^expo-secure-store$/, replacement: path.resolve(process.cwd(), "tests/helpers/expoSecureStoreStub.ts") },
      { find: /^@\//, replacement: path.resolve(process.cwd(), "src") + "/" },
    ],
  },
});
