CREATE TABLE vc_module_reviews (
 id text PRIMARY KEY NOT NULL,
 screening_run_id text NOT NULL REFERENCES screening_runs(id) ON DELETE restrict,
 dimension_key text NOT NULL,
 version integer NOT NULL,
 action text NOT NULL CHECK(action IN ('approve','edit','flag')),
 reason text NOT NULL,
 criterion_snapshot text NOT NULL,
 source_result_id text NOT NULL REFERENCES screening_results(id) ON DELETE restrict,
 reviewer text NOT NULL,
 created_at integer NOT NULL,
 UNIQUE(screening_run_id,dimension_key,version)
);
--> statement-breakpoint
CREATE TABLE vc_screening_reports (
 id text PRIMARY KEY NOT NULL,
 deal_id text NOT NULL REFERENCES deals(id) ON DELETE restrict,
 screening_run_id text NOT NULL REFERENCES screening_runs(id) ON DELETE restrict,
 decision_override_id text NOT NULL REFERENCES decision_overrides(id) ON DELETE restrict,
 version integer NOT NULL,
 request_id text NOT NULL UNIQUE,
 request_hash text NOT NULL,
 snapshot text NOT NULL,
 content_hash text NOT NULL,
 reviewer text NOT NULL,
 created_at integer NOT NULL,
 UNIQUE(deal_id,version)
);
--> statement-breakpoint
CREATE INDEX vc_module_reviews_run_idx ON vc_module_reviews(screening_run_id,dimension_key,version);
