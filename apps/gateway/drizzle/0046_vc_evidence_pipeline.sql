ALTER TABLE `source_versions` ADD `parsed_content_hash` text;
--> statement-breakpoint
ALTER TABLE `evidence_items` ADD `block_index` integer;
--> statement-breakpoint
ALTER TABLE `evidence_items` ADD `locator_metadata` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `evidence_items` ADD `supersedes_id` text REFERENCES `evidence_items`(`id`) ON DELETE restrict;
--> statement-breakpoint
ALTER TABLE `evidence_items` ADD `created_by` text DEFAULT 'pipeline' NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `source_versions_parsed_hash_idx` ON `source_versions` (`parsed_content_hash`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `evidence_items_supersedes_idx` ON `evidence_items` (`supersedes_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `evidence_items_stable_block_idx` ON `evidence_items` (`source_version_id`,`location_type`,`location_value`,`content_hash`);
