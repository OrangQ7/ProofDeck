CREATE TABLE IF NOT EXISTS `funds` (
  `id` text PRIMARY KEY NOT NULL, `name` text NOT NULL, `thesis` text NOT NULL,
  `base_currency` text DEFAULT 'USD' NOT NULL, `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL, `deleted_at` integer
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `rubric_versions` (
  `id` text PRIMARY KEY NOT NULL, `fund_id` text NOT NULL, `stage` text NOT NULL,
  `version` integer NOT NULL, `status` text DEFAULT 'draft' NOT NULL,
  `name` text NOT NULL, `published_at` integer, `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL, `deleted_at` integer,
  FOREIGN KEY (`fund_id`) REFERENCES `funds`(`id`) ON DELETE restrict,
  CHECK (`status` IN ('draft','published','superseded'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `rubric_versions_fund_stage_version_idx` ON `rubric_versions` (`fund_id`,`stage`,`version`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `rubric_dimensions` (
  `id` text PRIMARY KEY NOT NULL, `rubric_version_id` text NOT NULL,
  `dimension_key` text NOT NULL, `criterion_key` text NOT NULL, `label` text NOT NULL,
  `weight_bps` integer NOT NULL, `ordinal` integer NOT NULL, `scoring_guide` text NOT NULL,
  `required_evidence` text DEFAULT '[]' NOT NULL, `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL, `deleted_at` integer,
  FOREIGN KEY (`rubric_version_id`) REFERENCES `rubric_versions`(`id`) ON DELETE restrict,
  CHECK (`weight_bps` >= 0 AND `weight_bps` <= 10000)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `rubric_dimensions_version_criterion_idx` ON `rubric_dimensions` (`rubric_version_id`,`criterion_key`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `fund_memories` (
  `id` text PRIMARY KEY NOT NULL, `fund_id` text NOT NULL, `memory_type` text NOT NULL,
  `content` text NOT NULL, `status` text DEFAULT 'candidate' NOT NULL,
  `source_decision_id` text, `approved_by` text, `approved_at` integer,
  `supersedes_id` text, `created_by` text NOT NULL, `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL, `deleted_at` integer,
  FOREIGN KEY (`fund_id`) REFERENCES `funds`(`id`) ON DELETE restrict,
  FOREIGN KEY (`supersedes_id`) REFERENCES `fund_memories`(`id`) ON DELETE restrict,
  CHECK (`memory_type` IN ('fund','deal_history','decision','evidence')),
  CHECK (`status` IN ('candidate','reviewed','approved','rejected','superseded'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fund_memories_fund_status_idx` ON `fund_memories` (`fund_id`,`status`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `companies` (
  `id` text PRIMARY KEY NOT NULL, `name` text NOT NULL, `canonical_name` text NOT NULL,
  `website` text, `sector` text, `geography` text, `description` text,
  `created_at` integer NOT NULL, `updated_at` integer NOT NULL, `deleted_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `companies_canonical_name_idx` ON `companies` (`canonical_name`) WHERE `deleted_at` IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `deals` (
  `id` text PRIMARY KEY NOT NULL, `fund_id` text NOT NULL, `company_id` text NOT NULL,
  `stage` text NOT NULL, `round_name` text NOT NULL, `status` text DEFAULT 'new' NOT NULL,
  `owner` text, `next_action` text, `opened_at` integer NOT NULL, `closed_at` integer,
  `created_at` integer NOT NULL, `updated_at` integer NOT NULL, `deleted_at` integer,
  FOREIGN KEY (`fund_id`) REFERENCES `funds`(`id`) ON DELETE restrict,
  FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `deals_fund_status_idx` ON `deals` (`fund_id`,`status`,`updated_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `deals_company_idx` ON `deals` (`company_id`,`opened_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `deal_status_events` (
  `id` text PRIMARY KEY NOT NULL, `deal_id` text NOT NULL, `from_status` text,
  `to_status` text NOT NULL, `reason` text, `actor` text NOT NULL, `occurred_at` integer NOT NULL,
  `created_at` integer NOT NULL, `updated_at` integer NOT NULL,
  FOREIGN KEY (`deal_id`) REFERENCES `deals`(`id`) ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `deal_status_events_timeline_idx` ON `deal_status_events` (`deal_id`,`occurred_at`,`id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `deal_materials` (
  `id` text PRIMARY KEY NOT NULL, `deal_id` text NOT NULL, `source_kind` text NOT NULL,
  `source_ref` text NOT NULL, `title` text NOT NULL, `material_type` text NOT NULL,
  `current_version` integer DEFAULT 1 NOT NULL, `rights_class` text DEFAULT 'user_provided' NOT NULL,
  `ai_processing_allowed` integer DEFAULT true NOT NULL, `storage_allowed` integer DEFAULT true NOT NULL,
  `created_at` integer NOT NULL, `updated_at` integer NOT NULL, `deleted_at` integer,
  FOREIGN KEY (`deal_id`) REFERENCES `deals`(`id`) ON DELETE restrict,
  CHECK (`rights_class` IN ('user_provided','public','licensed'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `deal_materials_deal_idx` ON `deal_materials` (`deal_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `source_versions` (
  `id` text PRIMARY KEY NOT NULL, `deal_material_id` text NOT NULL, `version` integer NOT NULL,
  `content_hash` text NOT NULL, `mime_type` text, `byte_size` integer, `source_date` integer,
  `ingested_at` integer NOT NULL, `metadata` text DEFAULT '{}' NOT NULL,
  `created_at` integer NOT NULL, `updated_at` integer NOT NULL,
  FOREIGN KEY (`deal_material_id`) REFERENCES `deal_materials`(`id`) ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `source_versions_material_version_idx` ON `source_versions` (`deal_material_id`,`version`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `evidence_items` (
  `id` text PRIMARY KEY NOT NULL, `source_version_id` text NOT NULL,
  `location_type` text NOT NULL, `location_value` text NOT NULL, `quoted_text` text NOT NULL,
  `evidence_type` text NOT NULL, `source_date` integer, `ingested_at` integer NOT NULL,
  `content_hash` text NOT NULL, `disabled_at` integer, `disabled_reason` text,
  `created_at` integer NOT NULL, `updated_at` integer NOT NULL,
  FOREIGN KEY (`source_version_id`) REFERENCES `source_versions`(`id`) ON DELETE restrict,
  CHECK (`location_type` IN ('page','paragraph','timestamp','cell','url-fragment')),
  CHECK (`evidence_type` IN ('founder_claim','verified_fact','external_evidence','analyst_note'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `evidence_items_source_location_idx` ON `evidence_items` (`source_version_id`,`location_type`,`location_value`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `claims` (
  `id` text PRIMARY KEY NOT NULL, `deal_id` text NOT NULL, `claim_text` text NOT NULL,
  `claim_type` text NOT NULL, `verification_state` text DEFAULT 'unknown' NOT NULL,
  `confidence` real, `created_by` text NOT NULL, `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL, `deleted_at` integer,
  FOREIGN KEY (`deal_id`) REFERENCES `deals`(`id`) ON DELETE restrict,
  CHECK (`claim_type` IN ('founder_claim','verified_fact','inference','analyst_note')),
  CHECK (`verification_state` IN ('confirmed','plausible','unsupported','conflict','unknown')),
  CHECK (`confidence` IS NULL OR (`confidence` >= 0 AND `confidence` <= 1))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `claims_deal_state_idx` ON `claims` (`deal_id`,`verification_state`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `claim_evidence_links` (
  `id` text PRIMARY KEY NOT NULL, `claim_id` text NOT NULL, `evidence_item_id` text NOT NULL,
  `relationship` text NOT NULL, `created_by` text NOT NULL, `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL, `deleted_at` integer,
  FOREIGN KEY (`claim_id`) REFERENCES `claims`(`id`) ON DELETE restrict,
  FOREIGN KEY (`evidence_item_id`) REFERENCES `evidence_items`(`id`) ON DELETE restrict,
  CHECK (`relationship` IN ('supports','refutes','context'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `claim_evidence_links_unique_idx` ON `claim_evidence_links` (`claim_id`,`evidence_item_id`,`relationship`) WHERE `deleted_at` IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `screening_runs` (
  `id` text PRIMARY KEY NOT NULL, `deal_id` text NOT NULL, `rubric_version_id` text NOT NULL,
  `status` text DEFAULT 'queued' NOT NULL, `model` text, `prompt_version` text,
  `input_evidence_ids` text DEFAULT '[]' NOT NULL, `started_at` integer, `completed_at` integer,
  `created_at` integer NOT NULL, `updated_at` integer NOT NULL, `deleted_at` integer,
  FOREIGN KEY (`deal_id`) REFERENCES `deals`(`id`) ON DELETE restrict,
  FOREIGN KEY (`rubric_version_id`) REFERENCES `rubric_versions`(`id`) ON DELETE restrict,
  CHECK (`status` IN ('queued','running','completed','failed','cancelled'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `screening_runs_deal_created_idx` ON `screening_runs` (`deal_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `dimension_scores` (
  `id` text PRIMARY KEY NOT NULL, `screening_run_id` text NOT NULL, `dimension_key` text NOT NULL,
  `criterion_key` text NOT NULL, `raw_score` integer, `normalized_score` real,
  `confidence` real, `rationale` text NOT NULL, `rubric_version_id` text NOT NULL,
  `created_at` integer NOT NULL, `updated_at` integer NOT NULL,
  FOREIGN KEY (`screening_run_id`) REFERENCES `screening_runs`(`id`) ON DELETE restrict,
  FOREIGN KEY (`rubric_version_id`) REFERENCES `rubric_versions`(`id`) ON DELETE restrict,
  CHECK (`raw_score` IS NULL OR (`raw_score` >= 0 AND `raw_score` <= 4)),
  CHECK (`confidence` IS NULL OR (`confidence` >= 0 AND `confidence` <= 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `dimension_scores_run_criterion_idx` ON `dimension_scores` (`screening_run_id`,`criterion_key`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `screening_results` (
  `id` text PRIMARY KEY NOT NULL, `screening_run_id` text NOT NULL,
  `fund_fit` text NOT NULL, `screening_score` real, `evidence_coverage` real NOT NULL,
  `quant_signal` real, `critical_risk_count` integer DEFAULT 0 NOT NULL,
  `suggested_result` text NOT NULL, `summary` text NOT NULL,
  `created_at` integer NOT NULL, `updated_at` integer NOT NULL,
  FOREIGN KEY (`screening_run_id`) REFERENCES `screening_runs`(`id`) ON DELETE restrict,
  CHECK (`fund_fit` IN ('pass','fail','unknown')),
  CHECK (`suggested_result` IN ('reject','watch','watch_requires_review','proceed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `screening_results_run_idx` ON `screening_results` (`screening_run_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `decision_overrides` (
  `id` text PRIMARY KEY NOT NULL, `screening_result_id` text NOT NULL,
  `original_result` text NOT NULL, `overridden_result` text NOT NULL, `reason` text NOT NULL,
  `reviewer` text NOT NULL, `created_at` integer NOT NULL, `updated_at` integer NOT NULL,
  `deleted_at` integer,
  FOREIGN KEY (`screening_result_id`) REFERENCES `screening_results`(`id`) ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `decision_overrides_result_idx` ON `decision_overrides` (`screening_result_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `decision_memories` (
  `id` text PRIMARY KEY NOT NULL, `deal_id` text NOT NULL, `screening_result_id` text,
  `content` text NOT NULL, `status` text DEFAULT 'candidate' NOT NULL,
  `approved_by` text, `approved_at` integer, `supersedes_id` text,
  `created_by` text NOT NULL, `created_at` integer NOT NULL, `updated_at` integer NOT NULL,
  `deleted_at` integer,
  FOREIGN KEY (`deal_id`) REFERENCES `deals`(`id`) ON DELETE restrict,
  FOREIGN KEY (`screening_result_id`) REFERENCES `screening_results`(`id`) ON DELETE restrict,
  FOREIGN KEY (`supersedes_id`) REFERENCES `decision_memories`(`id`) ON DELETE restrict,
  CHECK (`status` IN ('candidate','reviewed','approved','rejected','superseded'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `decision_memories_deal_status_idx` ON `decision_memories` (`deal_id`,`status`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `audit_events` (
  `id` text PRIMARY KEY NOT NULL, `fund_id` text, `deal_id` text,
  `actor` text NOT NULL, `action` text NOT NULL, `entity_type` text NOT NULL,
  `entity_id` text NOT NULL, `before_value` text, `after_value` text,
  `reason` text, `occurred_at` integer NOT NULL, `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  FOREIGN KEY (`fund_id`) REFERENCES `funds`(`id`) ON DELETE restrict,
  FOREIGN KEY (`deal_id`) REFERENCES `deals`(`id`) ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `audit_events_deal_timeline_idx` ON `audit_events` (`deal_id`,`occurred_at`,`id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `audit_events_entity_idx` ON `audit_events` (`entity_type`,`entity_id`,`occurred_at`);
