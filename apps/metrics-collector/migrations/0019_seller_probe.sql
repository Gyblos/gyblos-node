CREATE TABLE `collector_agg_probe_daily` (
	`day` text NOT NULL,
	`seller_node_id` text NOT NULL,
	`model_id` text NOT NULL,
	`variant` text NOT NULL,
	`quantization` text NOT NULL,
	`completed` integer NOT NULL,
	`failed` integer NOT NULL,
	`first_text_hist` text NOT NULL,
	`tpot_hist` text NOT NULL,
	`tokens_per_second_hist` text NOT NULL,
	`formula_version` integer NOT NULL,
	`aggregated_at` integer NOT NULL,
	PRIMARY KEY(`day`, `seller_node_id`, `model_id`, `variant`, `quantization`)
);

CREATE INDEX `collector_agg_probe_daily_by_seller` ON `collector_agg_probe_daily` (`seller_node_id`,`day`);
CREATE TABLE `collector_agg_probe_hourly` (
	`hour` integer NOT NULL,
	`seller_node_id` text NOT NULL,
	`model_id` text NOT NULL,
	`variant` text NOT NULL,
	`quantization` text NOT NULL,
	`completed` integer NOT NULL,
	`failed` integer NOT NULL,
	`first_text_hist` text NOT NULL,
	`tpot_hist` text NOT NULL,
	`tokens_per_second_hist` text NOT NULL,
	`formula_version` integer NOT NULL,
	`aggregated_at` integer NOT NULL,
	PRIMARY KEY(`hour`, `seller_node_id`, `model_id`, `variant`, `quantization`)
);

CREATE INDEX `collector_agg_probe_hourly_by_seller` ON `collector_agg_probe_hourly` (`seller_node_id`,`hour`);
CREATE TABLE `collector_probe_observations` (
	`event_key` text PRIMARY KEY NOT NULL,
	`envelope_id` text NOT NULL,
	`event_index` integer NOT NULL,
	`type` text NOT NULL,
	`at` integer NOT NULL,
	`request_id` text,
	`seller_node_id` text,
	`model_id` text NOT NULL,
	`record_json` text NOT NULL,
	`inserted_at` integer NOT NULL
);

CREATE INDEX `collector_probe_observations_by_at` ON `collector_probe_observations` (`at`);
CREATE INDEX `collector_probe_observations_by_inserted` ON `collector_probe_observations` (`inserted_at`);