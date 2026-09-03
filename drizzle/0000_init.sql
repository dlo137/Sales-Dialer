CREATE TABLE `call_attempts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lead_id` integer NOT NULL,
	`list_id` integer NOT NULL,
	`session_id` integer,
	`attempt_number` integer NOT NULL,
	`provider` text DEFAULT 'device' NOT NULL,
	`provider_call_id` text,
	`phone_number` text NOT NULL,
	`provider_status` text,
	`call_state` text DEFAULT 'DIALING' NOT NULL,
	`outcome` text,
	`started_at` integer,
	`answered_at` integer,
	`ended_at` integer,
	`duration_seconds` integer,
	`error_message` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`list_id`) REFERENCES `lead_lists`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `call_attempts_lead_idx` ON `call_attempts` (`lead_id`);--> statement-breakpoint
CREATE INDEX `call_attempts_list_idx` ON `call_attempts` (`list_id`);--> statement-breakpoint
CREATE INDEX `call_attempts_session_idx` ON `call_attempts` (`session_id`);--> statement-breakpoint
CREATE INDEX `call_attempts_created_idx` ON `call_attempts` (`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `call_attempts_provider_call_idx` ON `call_attempts` (`provider_call_id`);--> statement-breakpoint
CREATE TABLE `dialing_sessions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`list_id` integer NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`current_lead_id` integer,
	`started_at` integer DEFAULT (unixepoch()) NOT NULL,
	`ended_at` integer,
	`dialing_mode` text DEFAULT 'manual' NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`list_id`) REFERENCES `lead_lists`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `dialing_sessions_list_idx` ON `dialing_sessions` (`list_id`,`status`);--> statement-breakpoint
CREATE TABLE `lead_lists` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`source_type` text DEFAULT 'manual' NOT NULL,
	`original_filename` text,
	`is_archived` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `lead_lists_archived_idx` ON `lead_lists` (`is_archived`);--> statement-breakpoint
CREATE TABLE `lead_notes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lead_id` integer NOT NULL,
	`call_attempt_id` integer,
	`body` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `lead_notes_lead_idx` ON `lead_notes` (`lead_id`);--> statement-breakpoint
CREATE TABLE `leads` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`list_id` integer NOT NULL,
	`first_name` text,
	`last_name` text,
	`full_name` text,
	`company` text,
	`email` text,
	`phone_primary` text,
	`phone_primary_raw` text,
	`phone_secondary` text,
	`phone_secondary_raw` text,
	`address` text,
	`city` text,
	`state` text,
	`postal_code` text,
	`notes` text,
	`temperature` text DEFAULT 'unclassified' NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`last_call_at` integer,
	`next_attempt_at` integer,
	`last_outcome` text,
	`is_dnc` integer DEFAULT false NOT NULL,
	`is_archived` integer DEFAULT false NOT NULL,
	`follow_up_at` integer,
	`follow_up_note` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`list_id`) REFERENCES `lead_lists`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `leads_list_idx` ON `leads` (`list_id`);--> statement-breakpoint
CREATE INDEX `leads_queue_idx` ON `leads` (`list_id`,`is_archived`,`is_dnc`,`attempt_count`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `leads_phone_idx` ON `leads` (`phone_primary`);--> statement-breakpoint
CREATE INDEX `leads_list_phone_idx` ON `leads` (`list_id`,`phone_primary`);--> statement-breakpoint
CREATE INDEX `leads_status_idx` ON `leads` (`list_id`,`status`);--> statement-breakpoint
CREATE INDEX `leads_follow_up_idx` ON `leads` (`follow_up_at`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `suppression_list` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`phone_number` text NOT NULL,
	`reason` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `suppression_phone_idx` ON `suppression_list` (`phone_number`);