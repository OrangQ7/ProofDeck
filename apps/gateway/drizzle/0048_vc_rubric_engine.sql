ALTER TABLE `funds` ADD `target_stages` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `funds` ADD `target_sectors` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `funds` ADD `target_geographies` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `funds` ADD `check_size_min` real;
--> statement-breakpoint
ALTER TABLE `funds` ADD `check_size_max` real;
--> statement-breakpoint
ALTER TABLE `funds` ADD `hard_exclusions` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `deals` ADD `requested_check_size` real;
--> statement-breakpoint
ALTER TABLE `rubric_versions` ADD `change_note` text;
--> statement-breakpoint
ALTER TABLE `rubric_versions` ADD `created_by` text DEFAULT 'system' NOT NULL;
--> statement-breakpoint
ALTER TABLE `rubric_versions` ADD `published_by` text;
--> statement-breakpoint
ALTER TABLE `rubric_versions` ADD `content_hash` text;
--> statement-breakpoint
ALTER TABLE `rubric_versions` ADD `supersedes_id` text REFERENCES `rubric_versions`(`id`) ON DELETE restrict;
--> statement-breakpoint
ALTER TABLE `rubric_dimensions` ADD `score_definitions` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `rubric_dimensions` ADD `critical_red_flags` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `rubric_hard_gates` (
  `id` text PRIMARY KEY NOT NULL, `rubric_version_id` text NOT NULL,
  `gate_key` text NOT NULL, `label` text NOT NULL, `field` text NOT NULL,
  `operator` text NOT NULL, `expected_value` text NOT NULL,
  `ordinal` integer NOT NULL, `created_at` integer NOT NULL, `updated_at` integer NOT NULL,
  FOREIGN KEY (`rubric_version_id`) REFERENCES `rubric_versions`(`id`) ON DELETE restrict,
  CHECK (`operator` IN ('in','not_in','between'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `rubric_hard_gates_version_key_idx` ON `rubric_hard_gates` (`rubric_version_id`,`gate_key`);
--> statement-breakpoint
ALTER TABLE `screening_runs` ADD `rubric_content_hash` text;
--> statement-breakpoint
ALTER TABLE `dimension_scores` ADD `evidence_ids` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `dimension_scores` ADD `criterion_snapshot` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `screening_results` ADD `computation_snapshot` text DEFAULT '{}' NOT NULL;
