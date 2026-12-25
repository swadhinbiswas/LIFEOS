CREATE TABLE `autopilot_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`action` text NOT NULL,
	`source` text DEFAULT 'autopilot' NOT NULL,
	`classification` text NOT NULL,
	`status` text DEFAULT 'awaiting_approval' NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`reason` text,
	`template_key` text,
	`recipient` text,
	`account_id` text,
	`payload` text DEFAULT '{}' NOT NULL,
	`result` text,
	`error` text,
	`dedupe_key` text,
	`undo_deadline` integer,
	`approved_at` integer,
	`executed_at` integer,
	`undone_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `autopilot_actions_dedupe_unq` ON `autopilot_actions` (`user_id`,`dedupe_key`);--> statement-breakpoint
CREATE INDEX `autopilot_actions_status_idx` ON `autopilot_actions` (`user_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `autopilot_actions_cost_idx` ON `autopilot_actions` (`user_id`,`action`,`executed_at`);--> statement-breakpoint
CREATE TABLE `autopilot_job_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`user_id` text NOT NULL,
	`level` text DEFAULT 'info' NOT NULL,
	`message` text NOT NULL,
	`detail` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `autopilot_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `autopilot_job_logs_job_idx` ON `autopilot_job_logs` (`job_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `autopilot_job_logs_user_idx` ON `autopilot_job_logs` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `autopilot_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 3 NOT NULL,
	`run_at` integer NOT NULL,
	`locked_by` text,
	`locked_at` integer,
	`started_at` integer,
	`finished_at` integer,
	`last_error` text,
	`dedupe_key` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `autopilot_jobs_dedupe_unq` ON `autopilot_jobs` (`user_id`,`dedupe_key`);--> statement-breakpoint
CREATE INDEX `autopilot_jobs_due_idx` ON `autopilot_jobs` (`status`,`run_at`);--> statement-breakpoint
CREATE INDEX `autopilot_jobs_user_idx` ON `autopilot_jobs` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `autopilot_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`kill_switch` integer DEFAULT false NOT NULL,
	`morning_brief_enabled` integer DEFAULT true NOT NULL,
	`morning_brief_time` text DEFAULT '08:00' NOT NULL,
	`evening_review_enabled` integer DEFAULT true NOT NULL,
	`evening_review_time` text DEFAULT '21:00' NOT NULL,
	`email_triage_enabled` integer DEFAULT true NOT NULL,
	`reminders_enabled` integer DEFAULT true NOT NULL,
	`social_publish_enabled` integer DEFAULT true NOT NULL,
	`daily_send_cap` integer DEFAULT 10 NOT NULL,
	`daily_publish_cap` integer DEFAULT 5 NOT NULL,
	`daily_ai_budget_micros` integer DEFAULT 1000000 NOT NULL,
	`daily_ai_runs` integer DEFAULT 100 NOT NULL,
	`undo_window_minutes` integer DEFAULT 15 NOT NULL,
	`allowed_recipients` text DEFAULT '[]' NOT NULL,
	`allowed_templates` text DEFAULT '[]' NOT NULL,
	`allowed_accounts` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `autopilot_settings_user_id_unique` ON `autopilot_settings` (`user_id`);--> statement-breakpoint
CREATE INDEX `autopilot_settings_user_idx` ON `autopilot_settings` (`user_id`);--> statement-breakpoint
CREATE TABLE `gmail_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`email` text NOT NULL,
	`access_token_encrypted` text NOT NULL,
	`refresh_token_encrypted` text,
	`token_expires_at` integer,
	`scopes` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'connected' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `gmail_connections_user_id_unique` ON `gmail_connections` (`user_id`);--> statement-breakpoint
CREATE INDEX `gmail_connections_user_idx` ON `gmail_connections` (`user_id`);--> statement-breakpoint
CREATE TABLE `gmail_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`gmail_message_id` text NOT NULL,
	`gmail_thread_id` text,
	`gmail_draft_id` text,
	`to_address` text DEFAULT '' NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`body` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `gmail_drafts_user_idx` ON `gmail_drafts` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `gmail_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`gmail_id` text NOT NULL,
	`thread_id` text,
	`from_address` text DEFAULT '' NOT NULL,
	`from_name` text DEFAULT '' NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`snippet` text DEFAULT '' NOT NULL,
	`body_text` text DEFAULT '' NOT NULL,
	`received_at` integer NOT NULL,
	`labels` text DEFAULT '[]' NOT NULL,
	`triage_category` text,
	`triage_summary` text,
	`triage_json` text,
	`processed_at` integer,
	`card_id` text,
	`application_id` text,
	`draft_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `gmail_messages_dedupe_unq` ON `gmail_messages` (`user_id`,`gmail_id`);--> statement-breakpoint
CREATE INDEX `gmail_messages_user_idx` ON `gmail_messages` (`user_id`,`received_at`);--> statement-breakpoint
CREATE TABLE `social_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`provider` text NOT NULL,
	`external_id` text NOT NULL,
	`handle` text DEFAULT '' NOT NULL,
	`access_token_encrypted` text NOT NULL,
	`refresh_token_encrypted` text,
	`token_expires_at` integer,
	`scopes` text DEFAULT '' NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `social_accounts_unq` ON `social_accounts` (`user_id`,`provider`,`external_id`);--> statement-breakpoint
CREATE INDEX `social_accounts_user_idx` ON `social_accounts` (`user_id`);--> statement-breakpoint
CREATE TABLE `social_posts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`body` text NOT NULL,
	`template_key` text,
	`status` text DEFAULT 'draft' NOT NULL,
	`scheduled_for` integer,
	`published_at` integer,
	`external_post_id` text,
	`error` text,
	`undo_deadline` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `social_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `social_posts_user_idx` ON `social_posts` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `social_posts_due_idx` ON `social_posts` (`status`,`scheduled_for`);--> statement-breakpoint
CREATE TABLE `telegram_link_codes` (
	`code` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `telegram_link_codes_user_idx` ON `telegram_link_codes` (`user_id`);--> statement-breakpoint
CREATE TABLE `telegram_links` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`chat_id` text NOT NULL,
	`username` text,
	`linked_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `telegram_links_user_id_unique` ON `telegram_links` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `telegram_links_chat_id_unique` ON `telegram_links` (`chat_id`);--> statement-breakpoint
CREATE INDEX `telegram_links_user_idx` ON `telegram_links` (`user_id`);