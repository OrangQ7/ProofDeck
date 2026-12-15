CREATE TABLE `vc_memories` (
  `id` text PRIMARY KEY NOT NULL,
  `fund_id` text NOT NULL REFERENCES `funds`(`id`) ON DELETE restrict,
  `deal_id` text REFERENCES `deals`(`id`) ON DELETE restrict,
  `memory_type` text NOT NULL CHECK (`memory_type` IN ('fund','deal_history','decision','evidence')),
  `content` text NOT NULL,
  `status` text NOT NULL DEFAULT 'candidate' CHECK (`status` IN ('candidate','reviewed','approved','rejected','superseded')),
  `dimension_key` text, `stage` text, `sector` text,
  `source_run_id` text REFERENCES `screening_runs`(`id`) ON DELETE restrict,
  `source_override_id` text REFERENCES `decision_overrides`(`id`) ON DELETE restrict,
  `evidence_ids` text NOT NULL DEFAULT '[]',
  `evidence_relationship` text NOT NULL DEFAULT 'context' CHECK (`evidence_relationship` IN ('supports','refutes','context')),
  `source_snapshot` text NOT NULL DEFAULT '{}',
  `source_key` text UNIQUE,
  `supersedes_id` text REFERENCES `vc_memories`(`id`) ON DELETE restrict,
  `replaced_by_id` text REFERENCES `vc_memories`(`id`) ON DELETE restrict,
  `reviewed_by` text, `reviewed_at` integer, `approved_by` text, `approved_at` integer,
  `created_by` text NOT NULL, `created_at` integer NOT NULL, `updated_at` integer NOT NULL,
  `deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `vc_memories_fund_status_type_idx` ON `vc_memories` (`fund_id`,`status`,`memory_type`);
--> statement-breakpoint
CREATE INDEX `vc_memories_source_run_idx` ON `vc_memories` (`source_run_id`);
--> statement-breakpoint
ALTER TABLE `decision_overrides` ADD `evidence_ids` text NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE `decision_overrides` ADD `source_snapshot` text NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE `decision_overrides` ADD `previous_override_id` text REFERENCES `decision_overrides`(`id`) ON DELETE restrict;
--> statement-breakpoint
INSERT INTO `vc_memories` (`id`,`fund_id`,`memory_type`,`content`,`status`,`source_snapshot`,`source_key`,`approved_by`,`approved_at`,`created_by`,`created_at`,`updated_at`,`deleted_at`)
SELECT id,fund_id,memory_type,content,CASE WHEN status IN ('rejected','superseded') THEN 'rejected' WHEN memory_type='fund' AND status IN ('approved','candidate','reviewed') THEN status ELSE 'candidate' END,
json_object('legacyTable','fund_memories','legacyId',id,'legacyStatus',status),'legacy:fund:'||id,approved_by,approved_at,created_by,created_at,updated_at,deleted_at FROM fund_memories;
--> statement-breakpoint
INSERT INTO `vc_memories` (`id`,`fund_id`,`deal_id`,`memory_type`,`content`,`status`,`source_run_id`,`source_snapshot`,`source_key`,`created_by`,`created_at`,`updated_at`,`deleted_at`)
SELECT m.id,d.fund_id,m.deal_id,'decision',m.content,CASE WHEN m.status IN ('rejected','superseded') THEN 'rejected' ELSE 'candidate' END,r.screening_run_id,
json_object('legacyTable','decision_memories','legacyId',m.id,'legacyStatus',m.status,'requiresProvenanceReview',1),'legacy:decision:'||m.id,m.created_by,m.created_at,m.updated_at,m.deleted_at
FROM decision_memories m JOIN deals d ON d.id=m.deal_id LEFT JOIN screening_results r ON r.id=m.screening_result_id;
