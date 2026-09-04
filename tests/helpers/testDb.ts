import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "@/db/schema";

/**
 * Node stand-in for the on-device database.
 *
 * expo-sqlite is a native module and cannot run off-device, so the test suite
 * aliases `@/db` to this file. Both drivers speak the same SQLite dialect and
 * share the same schema and the same generated migration, so the queue engine
 * and services under test are byte-for-byte the code that ships.
 */
const sqlite = new Database(":memory:");
sqlite.pragma("foreign_keys = ON");

// Every migration, in journal order — not just the initial one. The device
// applies the whole journal at launch, so pinning this to 0000 would let the
// test schema drift silently the moment a column is added.
const drizzleDir = path.join(process.cwd(), "drizzle");
const journal = JSON.parse(
  fs.readFileSync(path.join(drizzleDir, "meta", "_journal.json"), "utf8"),
) as { entries: { idx: number; tag: string }[] };

for (const entry of [...journal.entries].sort((a, b) => a.idx - b.idx)) {
  const migration = fs.readFileSync(path.join(drizzleDir, `${entry.tag}.sql`), "utf8");
  for (const statement of migration.split("--> statement-breakpoint")) {
    const sql = statement.trim();
    if (sql) sqlite.exec(sql);
  }
}

const database = drizzle(sqlite, { schema });

export function getDb() {
  return database as unknown as ReturnType<typeof drizzle<typeof schema>>;
}

export function getSqlite() {
  return sqlite;
}

export { schema };
