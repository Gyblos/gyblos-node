CREATE TABLE `collector_agg_seller_speed_daily` (
	`day` text NOT NULL,
	`seller_node_id` text NOT NULL,
	`model_id` text NOT NULL,
	`variant` text NOT NULL,
	`quantization` text NOT NULL,
	`paid` integer NOT NULL,
	`tpot_hist` text NOT NULL,
	`tokens_per_second_hist` text NOT NULL,
	`formula_version` integer NOT NULL,
	`aggregated_at` integer NOT NULL,
	PRIMARY KEY(`day`, `seller_node_id`, `model_id`, `variant`, `quantization`, `paid`)
);
--> statement-breakpoint
CREATE INDEX `collector_agg_seller_speed_daily_by_seller` ON `collector_agg_seller_speed_daily` (`seller_node_id`,`day`);--> statement-breakpoint
CREATE INDEX `collector_agg_seller_speed_daily_by_model` ON `collector_agg_seller_speed_daily` (`model_id`,`variant`,`quantization`,`day`,`paid`);--> statement-breakpoint
CREATE TABLE `collector_agg_seller_speed_hourly` (
	`hour` integer NOT NULL,
	`seller_node_id` text NOT NULL,
	`model_id` text NOT NULL,
	`variant` text NOT NULL,
	`quantization` text NOT NULL,
	`paid` integer NOT NULL,
	`tpot_hist` text NOT NULL,
	`tokens_per_second_hist` text NOT NULL,
	`formula_version` integer NOT NULL,
	`aggregated_at` integer NOT NULL,
	PRIMARY KEY(`hour`, `seller_node_id`, `model_id`, `variant`, `quantization`, `paid`)
);
--> statement-breakpoint
CREATE INDEX `collector_agg_seller_speed_hourly_by_seller` ON `collector_agg_seller_speed_hourly` (`seller_node_id`,`hour`);