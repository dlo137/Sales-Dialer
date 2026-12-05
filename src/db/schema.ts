import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

const now = sql`(unixepoch())`;

/** A named group of leads — "Monday Prospects", "Roofers", ... */
export const leadLists = sqliteTable(
  "lead_lists",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    description: text("description"),
    /** manual | csv | xlsx | image */
    sourceType: text("source_type").notNull().default("manual"),
    originalFilename: text("original_filename"),
    isArchived: integer("is_archived", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull().default(now),
    updatedAt: integer("updated_at").notNull().default(now),
  },
  (t) => [index("lead_lists_archived_idx").on(t.isArchived)],
);

export const leads = sqliteTable(
  "leads",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    listId: integer("list_id")
      .notNull()
      .references(() => leadLists.id, { onDelete: "cascade" }),

    firstName: text("first_name"),
    lastName: text("last_name"),
    fullName: text("full_name"),

    company: text("company"),
    email: text("email"),

    /** E.164 (e.g. +14075551212) — the canonical value used to dial and dedupe. */
    phonePrimary: text("phone_primary"),
    /** Exactly what was imported, kept so nothing is silently lost. */
    phonePrimaryRaw: text("phone_primary_raw"),
    phoneSecondary: text("phone_secondary"),
    phoneSecondaryRaw: text("phone_secondary_raw"),

    address: text("address"),
    city: text("city"),
    state: text("state"),
    postalCode: text("postal_code"),

    notes: text("notes"),

    /**
     * What colleagues wrote against this lead, as `{ "DW": "na", "AR": "nis" }`.
     *
     * A shared call sheet carries a column per person, headed by their
     * initials, holding their own shorthand. It is their record rather than
     * this app's, so it is stored verbatim and never rewritten.
     *
     * lib/dialing/priority.ts reads it to rank the queue, but only through the
     * vocabulary in lib/dialing/comments.ts and only where the meaning is
     * known: anything unrecognised ranks as neutral rather than being given a
     * meaning it never had.
     */
    coworkerNotes: text("coworker_notes"),

    /** hot | warm | cold | unclassified */
    temperature: text("temperature").notNull().default("unclassified"),
    /** See lib/dialing/outcomes.ts: new | attempted | answered | interested | ... */
    status: text("status").notNull().default("new"),

    attemptCount: integer("attempt_count").notNull().default(0),
    lastCallAt: integer("last_call_at"),
    /** Earliest unix-seconds timestamp at which this lead may be auto-dialed again. */
    nextAttemptAt: integer("next_attempt_at"),
    /** Outcome of the most recent finished attempt. */
    lastOutcome: text("last_outcome"),

    isDnc: integer("is_dnc", { mode: "boolean" }).notNull().default(false),
    isArchived: integer("is_archived", { mode: "boolean" }).notNull().default(false),

    followUpAt: integer("follow_up_at"),
    followUpNote: text("follow_up_note"),

    createdAt: integer("created_at").notNull().default(now),
    updatedAt: integer("updated_at").notNull().default(now),
  },
  (t) => [
    // The queue query filters on all of these, so keep them indexed: picking the
    // next lead stays an index lookup even on lists with thousands of rows.
    index("leads_list_idx").on(t.listId),
    index("leads_queue_idx").on(t.listId, t.isArchived, t.isDnc, t.attemptCount, t.nextAttemptAt),
    index("leads_phone_idx").on(t.phonePrimary),
    index("leads_list_phone_idx").on(t.listId, t.phonePrimary),
    index("leads_status_idx").on(t.listId, t.status),
    index("leads_follow_up_idx").on(t.followUpAt),
  ],
);

export const callAttempts = sqliteTable(
  "call_attempts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    leadId: integer("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    listId: integer("list_id")
      .notNull()
      .references(() => leadLists.id, { onDelete: "cascade" }),
    sessionId: integer("session_id"),

    /** 1-based, and never rewritten, so history stays complete. */
    attemptNumber: integer("attempt_number").notNull(),

    /** How the call was placed. "device" = the phone's own dialer. */
    provider: text("provider").notNull().default("device"),
    providerCallId: text("provider_call_id"),

    phoneNumber: text("phone_number").notNull(),

    /** Free-form status note, kept for parity with richer providers. */
    providerStatus: text("provider_status"),
    /** dialing | ended — the device cannot observe ringing/answered. */
    callState: text("call_state").notNull().default("DIALING"),
    /** Disposition chosen by the user — see lib/dialing/outcomes.ts. */
    outcome: text("outcome"),

    startedAt: integer("started_at"),
    answeredAt: integer("answered_at"),
    endedAt: integer("ended_at"),

    durationSeconds: integer("duration_seconds"),

    errorMessage: text("error_message"),

    /** The number the lead saw, as Twilio reported it (in-app calls only). */
    callerId: text("caller_id"),
    /** "own" (the user's verified number) or "shared" (the dialer's). */
    callerIdKind: text("caller_id_kind"),
    /** SHAKEN/STIR attestation Twilio gave the call: A, B or C. */
    stirStatus: text("stir_status"),

    createdAt: integer("created_at").notNull().default(now),
  },
  (t) => [
    index("call_attempts_lead_idx").on(t.leadId),
    index("call_attempts_list_idx").on(t.listId),
    index("call_attempts_session_idx").on(t.sessionId),
    index("call_attempts_created_idx").on(t.createdAt),
    // The floating call indicator asks "is a call open?" once a second for the
    // life of the app. Without this it is a full scan of every attempt ever
    // made, every second, and the common answer is no.
    index("call_attempts_state_idx").on(t.callState),
    uniqueIndex("call_attempts_provider_call_idx").on(t.providerCallId),
  ],
);

export const leadNotes = sqliteTable(
  "lead_notes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    leadId: integer("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    callAttemptId: integer("call_attempt_id"),
    body: text("body").notNull(),
    createdAt: integer("created_at").notNull().default(now),
    updatedAt: integer("updated_at").notNull().default(now),
  },
  (t) => [index("lead_notes_lead_idx").on(t.leadId)],
);

/** Numbers that must never be dialed again, across every list and future import. */
export const suppressionList = sqliteTable(
  "suppression_list",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** Always E.164. */
    phoneNumber: text("phone_number").notNull(),
    reason: text("reason"),
    createdAt: integer("created_at").notNull().default(now),
  },
  (t) => [uniqueIndex("suppression_phone_idx").on(t.phoneNumber)],
);

export const dialingSessions = sqliteTable(
  "dialing_sessions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    listId: integer("list_id")
      .notNull()
      .references(() => leadLists.id, { onDelete: "cascade" }),

    /** active | paused | ended */
    status: text("status").notNull().default("active"),

    currentLeadId: integer("current_lead_id"),

    startedAt: integer("started_at").notNull().default(now),
    endedAt: integer("ended_at"),

    /** manual | continuous | fast */
    dialingMode: text("dialing_mode").notNull().default("manual"),

    /**
     * JSON array of cities this session is restricted to, or NULL for the whole
     * list. Stored on the session rather than held in the screen so a resumed
     * session keeps dialing the same subset the user chose.
     */
    cityFilter: text("city_filter"),

    /**
     * JSON array of lead ids passed over in this session.
     *
     * Skipping only ever held back the lead on screen, so with three or more
     * leads the queue bounced between the same two forever. Remembering the
     * whole set walks down the list instead, and it is cleared once the list
     * runs out so a second pass can pick them up.
     */
    skippedLeadIds: text("skipped_lead_ids"),

    createdAt: integer("created_at").notNull().default(now),
    updatedAt: integer("updated_at").notNull().default(now),
  },
  (t) => [index("dialing_sessions_list_idx").on(t.listId, t.status)],
);

/** Single-user app, so a plain key/value bag is plenty. */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at").notNull().default(now),
});


export type LeadList = typeof leadLists.$inferSelect;
export type NewLeadList = typeof leadLists.$inferInsert;
export type Lead = typeof leads.$inferSelect;
export type NewLead = typeof leads.$inferInsert;
export type CallAttempt = typeof callAttempts.$inferSelect;
export type NewCallAttempt = typeof callAttempts.$inferInsert;
export type LeadNote = typeof leadNotes.$inferSelect;
export type SuppressionEntry = typeof suppressionList.$inferSelect;
export type DialingSession = typeof dialingSessions.$inferSelect;
