ALTER TABLE `claims` ADD `entity_key` text;
--> statement-breakpoint
ALTER TABLE `claims` ADD `dimension_key` text;
--> statement-breakpoint
ALTER TABLE `claims` ADD `criterion_key` text;
--> statement-breakpoint
ALTER TABLE `claims` ADD `metric_key` text;
--> statement-breakpoint
ALTER TABLE `claims` ADD `value_type` text;
--> statement-breakpoint
ALTER TABLE `claims` ADD `normalized_value_numeric` real;
--> statement-breakpoint
ALTER TABLE `claims` ADD `normalized_value_text` text;
--> statement-breakpoint
ALTER TABLE `claims` ADD `normalized_unit` text;
--> statement-breakpoint
ALTER TABLE `claims` ADD `period_label` text;
--> statement-breakpoint
ALTER TABLE `claims` ADD `source_fingerprint` text;
--> statement-breakpoint
ALTER TABLE `claims` ADD `extraction_method` text DEFAULT 'manual' NOT NULL;
--> statement-breakpoint
ALTER TABLE `claims` ADD `supersedes_id` text REFERENCES `claims`(`id`) ON DELETE restrict;
--> statement-breakpoint
ALTER TABLE `claims` ADD `disabled_at` integer;
--> statement-breakpoint
ALTER TABLE `claims` ADD `disabled_reason` text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `claims_source_fingerprint_idx` ON `claims` (`source_fingerprint`) WHERE `source_fingerprint` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `claims_deal_metric_period_idx` ON `claims` (`deal_id`,`entity_key`,`metric_key`,`period_label`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `claim_conflicts` (
  `id` text PRIMARY KEY NOT NULL, `deal_id` text NOT NULL, `entity_key` text NOT NULL,
  `metric_key` text NOT NULL, `period_label` text NOT NULL, `normalized_unit` text,
  `status` text DEFAULT 'open' NOT NULL, `conflict_kind` text NOT NULL,
  `summary` text NOT NULL, `fingerprint` text NOT NULL, `resolved_by` text,
  `resolution_note` text, `resolved_at` integer, `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  FOREIGN KEY (`deal_id`) REFERENCES `deals`(`id`) ON DELETE restrict,
  CHECK (`status` IN ('open','resolved','dismissed')),
  CHECK (`conflict_kind` IN ('value_mismatch','unit_mismatch'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `claim_conflicts_fingerprint_idx` ON `claim_conflicts` (`fingerprint`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `claim_conflicts_deal_status_idx` ON `claim_conflicts` (`deal_id`,`status`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `claim_conflict_members` (
  `id` text PRIMARY KEY NOT NULL, `conflict_id` text NOT NULL, `claim_id` text NOT NULL,
  `created_at` integer NOT NULL, `updated_at` integer NOT NULL,
  FOREIGN KEY (`conflict_id`) REFERENCES `claim_conflicts`(`id`) ON DELETE restrict,
  FOREIGN KEY (`claim_id`) REFERENCES `claims`(`id`) ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `claim_conflict_members_unique_idx` ON `claim_conflict_members` (`conflict_id`,`claim_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `missing_information` (
  `id` text PRIMARY KEY NOT NULL, `deal_id` text NOT NULL, `rubric_version_id` text NOT NULL,
  `dimension_key` text NOT NULL, `criterion_key` text NOT NULL, `criterion_label` text NOT NULL,
  `status` text DEFAULT 'unknown' NOT NULL, `reason` text NOT NULL,
  `resolution_claim_id` text, `generated_at` integer NOT NULL, `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  FOREIGN KEY (`deal_id`) REFERENCES `deals`(`id`) ON DELETE restrict,
  FOREIGN KEY (`rubric_version_id`) REFERENCES `rubric_versions`(`id`) ON DELETE restrict,
  FOREIGN KEY (`resolution_claim_id`) REFERENCES `claims`(`id`) ON DELETE restrict,
  CHECK (`status` IN ('unknown','resolved'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `missing_information_deal_rubric_criterion_idx` ON `missing_information` (`deal_id`,`rubric_version_id`,`criterion_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `missing_information_deal_status_idx` ON `missing_information` (`deal_id`,`status`,`dimension_key`);
