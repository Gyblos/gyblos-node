CREATE TABLE `collector_agg_seller_first_text_daily` (
	`day` text NOT NULL,
	`seller_node_id` text NOT NULL,
	`model_id` text NOT NULL,
	`variant` text NOT NULL,
	`quantization` text NOT NULL,
	`paid` integer NOT NULL,
	`first_text_hist` text NOT NULL,
	`formula_version` integer NOT NULL,
	`aggregated_at` integer NOT NULL,
	PRIMARY KEY(`day`, `seller_node_id`, `model_id`, `variant`, `quantization`, `paid`)
);

CREATE INDEX `collector_agg_seller_first_text_daily_by_seller` ON `collector_agg_seller_first_text_daily` (`seller_node_id`,`day`);
CREATE TABLE `collector_agg_seller_first_text_hourly` (
	`hour` integer NOT NULL,
	`seller_node_id` text NOT NULL,
	`model_id` text NOT NULL,
	`variant` text NOT NULL,
	`quantization` text NOT NULL,
	`paid` integer NOT NULL,
	`first_text_hist` text NOT NULL,
	`formula_version` integer NOT NULL,
	`aggregated_at` integer NOT NULL,
	PRIMARY KEY(`hour`, `seller_node_id`, `model_id`, `variant`, `quantization`, `paid`)
);

CREATE INDEX `collector_agg_seller_first_text_hourly_by_seller` ON `collector_agg_seller_first_text_hourly` (`seller_node_id`,`hour`);