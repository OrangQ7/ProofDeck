ALTER TABLE `deal_materials` ADD `uploaded_by` text;
--> statement-breakpoint
ALTER TABLE `deal_materials` ADD `processing_status` text DEFAULT 'stored' NOT NULL CHECK (`processing_status` IN ('stored','processing','ready','failed'));
--> statement-breakpoint
ALTER TABLE `deal_materials` ADD `processing_error` text;
--> statement-breakpoint
ALTER TABLE `deal_materials` ADD `retry_count` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `deal_materials` ADD `last_attempt_at` integer;
--> statement-breakpoint
ALTER TABLE `source_versions` ADD `storage_file_id` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `deal_materials_status_idx` ON `deal_materials` (`deal_id`,`processing_status`,`updated_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `source_versions_storage_file_idx` ON `source_versions` (`storage_file_id`);
