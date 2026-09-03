import type { Config } from "drizzle-kit";

/**
 * `driver: "expo"` makes drizzle-kit emit drizzle/migrations.js — a JS bundle of
 * the SQL that ships inside the app, so the database is built on the device at
 * first launch. There is no filesystem migration folder to read at runtime.
 */
export default {
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "sqlite",
  driver: "expo",
} satisfies Config;
