ALTER TABLE `screening_runs` ADD `run_kind` text DEFAULT 'manual' NOT NULL;
--> statement-breakpoint
ALTER TABLE `screening_runs` ADD `parameters` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `screening_runs` ADD `supersedes_run_id` text REFERENCES `screening_runs`(`id`) ON DELETE restrict;
--> statement-breakpoint
ALTER TABLE `screening_runs` ADD `cancel_requested_at` integer;
--> statement-breakpoint
ALTER TABLE `screening_runs` ADD `error_summary` text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `screening_module_runs` (
  `id` text PRIMARY KEY NOT NULL,
  `screening_run_id` text NOT NULL,
  `dimension_key` text NOT NULL,
  `status` text DEFAULT 'queued' NOT NULL,
  `attempt` integer DEFAULT 0 NOT NULL,
  `max_attempts` integer DEFAULT 2 NOT NULL,
  `model` text NOT NULL,
  `parameters` text DEFAULT '{}' NOT NULL,
  `prompt_version` text NOT NULL,
  `input_evidence_ids` text DEFAULT '[]' NOT NULL,
  `input_snapshot` text DEFAULT '{}' NOT NULL,
  `output_json` text,
  `error_code` text,
  `error_message` text,
  `timeout_ms` integer NOT NULL,
  `started_at` integer,
  `completed_at` integer,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  FOREIGN KEY (`screening_run_id`) REFERENCES `screening_runs`(`id`) ON DELETE restrict,
  CHECK (`status` IN ('queued','running','completed','failed','cancelled','timed_out'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `screening_module_runs_run_dimension_idx` ON `screening_module_runs` (`screening_run_id`,`dimension_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `screening_module_runs_status_idx` ON `screening_module_runs` (`status`,`updated_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `screening_module_attempts` (
  `id` text PRIMARY KEY NOT NULL,
  `module_run_id` text NOT NULL,
  `attempt` integer NOT NULL,
  `status` text NOT NULL,
  `model` text NOT NULL,
  `parameters` text DEFAULT '{}' NOT NULL,
  `prompt_version` text NOT NULL,
  `input_evidence_ids` text DEFAULT '[]' NOT NULL,
  `input_snapshot` text DEFAULT '{}' NOT NULL,
  `output_json` text,
  `error_code` text,
  `error_message` text,
  `started_at` integer NOT NULL,
  `completed_at` integer NOT NULL,
  `created_at` integer NOT NULL,
  FOREIGN KEY (`module_run_id`) REFERENCES `screening_module_runs`(`id`) ON DELETE restrict,
  CHECK (`status` IN ('completed','failed','cancelled','timed_out'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `screening_module_attempts_module_attempt_idx` ON `screening_module_attempts` (`module_run_id`,`attempt`);
--> statement-breakpoint
ALTER TABLE `dimension_scores` ADD `module_run_id` text REFERENCES `screening_module_runs`(`id`) ON DELETE restrict;
