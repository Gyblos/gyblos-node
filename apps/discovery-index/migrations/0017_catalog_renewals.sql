CREATE TABLE `discovery_waiting_catalogs` (
	`node_id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`sequence` integer NOT NULL,
	`issued_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`digest` text NOT NULL,
	`signed_json` text NOT NULL,
	`seller_policy` text,
	`models_json` text NOT NULL
);

CREATE INDEX `discovery_waiting_catalogs_by_expiry` ON `discovery_waiting_catalogs` (`expires_at`);