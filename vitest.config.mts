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
  },
  resolve: {
    alias: [
      // expo-sqlite is native; off-device the same schema runs on better-sqlite3.
      { find: /^@\/db$/, replacement: path.resolve(process.cwd(), "tests/helpers/testDb.ts") },
      // React Native's source is Flow, which Node cannot parse.
      { find: /^react-native$/, replacement: path.resolve(process.cwd(), "tests/helpers/reactNativeStub.ts") },
      { find: /^@\//, replacement: path.resolve(process.cwd(), "src") + "/" },
    ],
  },
});
