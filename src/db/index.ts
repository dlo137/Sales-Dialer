import { drizzle } from "drizzle-orm/expo-sqlite";
import { openDatabaseSync, type SQLiteDatabase } from "expo-sqlite";
import * as schema from "./schema";

/**
 * The database lives on the phone.
 *
 * expo-sqlite's synchronous API means every query in this app is a plain
 * function call — no async plumbing through the UI, and the same code shape as
 * the rules that were unit-tested off-device.
 *
 * The file is created inside the app's own sandbox on first launch and is
 * migrated by `useMigrations` in the root layout before any screen renders.
 */

export const DATABASE_NAME = "dialer.db";

let sqlite: SQLiteDatabase | null = null;
let database: ReturnType<typeof drizzle<typeof schema>> | null = null;

function connect() {
  if (!sqlite) {
    sqlite = openDatabaseSync(DATABASE_NAME, { enableChangeListener: true });
    // Foreign keys give us cascading deletes when a list is removed; WAL keeps
    // reads responsive while a write is in flight.
    sqlite.execSync("PRAGMA foreign_keys = ON;");
    sqlite.execSync("PRAGMA journal_mode = WAL;");
  }
  if (!database) {
    database = drizzle(sqlite, { schema });
  }
  return { sqlite, database };
}

/** The raw handle, needed by the migration hook and the drizzle devtools. */
export function getSqlite(): SQLiteDatabase {
  return connect().sqlite;
}

export function getDb() {
  return connect().database!;
}

export { schema };
