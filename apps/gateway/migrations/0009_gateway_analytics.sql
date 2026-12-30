CREATE TABLE `inference_access` (
	`owner` text NOT NULL,
	`day` integer NOT NULL,
	`kind` text NOT NULL,
	`code` integer NOT NULL,
	`total` integer NOT NULL,
	PRIMARY KEY(`owner`, `day`, `kind`, `code`),
	FOREIGN KEY (`owner`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `access_expiry` ON `inference_access` (`day`);
CREATE TABLE `product_activities` (
	`owner` text NOT NULL,
	`day` integer NOT NULL,
	`kind` text NOT NULL,
	`total` integer NOT NULL,
	PRIMARY KEY(`owner`, `day`, `kind`),
	FOREIGN KEY (`owner`) REFERENCES `product_members`(`owner`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `product_activity_time` ON `product_activities` (`day`,`kind`);
CREATE TABLE `product_checkout` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`reason` text NOT NULL,
	`created` integer NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `credit_orders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner`) REFERENCES `product_members`(`owner`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `product_checkout_time` ON `product_checkout` (`created`);
CREATE INDEX `product_checkout_owner` ON `product_checkout` (`owner`);
CREATE TABLE `product_choices` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`alternate` integer NOT NULL,
	`created` integer NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `managed_calls`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner`) REFERENCES `product_members`(`owner`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `product_choice_time` ON `product_choices` (`created`);
CREATE INDEX `product_choice_owner` ON `product_choices` (`owner`);
CREATE TABLE `product_coverage` (
	`hour` integer PRIMARY KEY NOT NULL,
	`timings` integer NOT NULL,
	`orders` integer NOT NULL
);

CREATE TABLE `product_deliveries` (
	`person` text NOT NULL,
	`name` text NOT NULL,
	`source` text NOT NULL,
	`operation` text NOT NULL,
	`occurred` integer NOT NULL,
	`sent` integer,
	`attempted` integer,
	PRIMARY KEY(`person`, `name`, `source`),
	FOREIGN KEY (`person`) REFERENCES `product_members`(`person`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `product_deliveries_operation_unique` ON `product_deliveries` (`operation`);
CREATE INDEX `product_dispatch` ON `product_deliveries` (`sent`,`attempted`,`occurred`);
CREATE INDEX `product_expiry` ON `product_deliveries` (`occurred`);
CREATE TABLE `product_exits` (
	`id` text PRIMARY KEY NOT NULL,
	`reason` text NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `product_logins`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE TABLE `inference_timings` (
	`id` text PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`streamed` integer NOT NULL,
	`duration` integer,
	`first_output` integer,
	`first_text` integer,
	`first_reasoning` integer,
	`first_tool` integer,
	`milli_tps` integer,
	`cached` integer,
	`reasoning_tokens` integer,
	`finalized` integer NOT NULL,
	`outcome` text NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `requests`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE TABLE `product_logins` (
	`id` text PRIMARY KEY NOT NULL,
	`visit` text NOT NULL,
	`started` integer NOT NULL,
	`completed` integer,
	`registered` integer,
	FOREIGN KEY (`visit`) REFERENCES `product_visits`(`visit`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `product_login_visit` ON `product_logins` (`visit`);
CREATE INDEX `product_login_age` ON `product_logins` (`started`);
CREATE TABLE `product_members` (
	`owner` text PRIMARY KEY NOT NULL,
	`person` text NOT NULL,
	`since` integer NOT NULL,
	FOREIGN KEY (`owner`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `product_members_person_unique` ON `product_members` (`person`);
CREATE TABLE `product_paths` (
	`owner` text PRIMARY KEY NOT NULL,
	`byok` integer,
	`network` integer,
	`managed` integer,
	FOREIGN KEY (`owner`) REFERENCES `product_members`(`owner`) ON UPDATE no action ON DELETE cascade
);

CREATE TABLE `prepared_reports` (
	`days` integer PRIMARY KEY NOT NULL,
	`lease` text NOT NULL,
	`claimed` integer NOT NULL,
	`checked` integer,
	`policy` text,
	`payload` text
);

CREATE TABLE `product_progress` (
	`id` integer PRIMARY KEY NOT NULL,
	`since` integer NOT NULL,
	`checked` integer NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`scan_start` integer,
	`scanned` integer,
	`gap` integer
);

CREATE TABLE `product_refusals` (
	`owner` text NOT NULL,
	`day` integer NOT NULL,
	`code` integer NOT NULL,
	`model` text NOT NULL,
	`first` integer NOT NULL,
	`total` integer NOT NULL,
	PRIMARY KEY(`owner`, `day`, `code`, `model`),
	FOREIGN KEY (`owner`) REFERENCES `product_members`(`owner`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `product_refusal_time` ON `product_refusals` (`day`);
CREATE TABLE `product_removals` (
	`reference` text PRIMARY KEY NOT NULL,
	`requested` integer NOT NULL
);

CREATE INDEX `product_erasure` ON `product_removals` (`requested`);
CREATE TABLE `operator_snapshot` (
	`id` integer PRIMARY KEY NOT NULL,
	`checked` integer NOT NULL,
	`totals` text NOT NULL
);

CREATE TABLE `product_reviews` (
	`id` text NOT NULL,
	`owner` text NOT NULL,
	`reason` text NOT NULL,
	`created` integer NOT NULL,
	PRIMARY KEY(`id`, `reason`),
	FOREIGN KEY (`id`) REFERENCES `credit_orders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner`) REFERENCES `product_members`(`owner`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `product_review_time` ON `product_reviews` (`created`);
CREATE INDEX `product_review_owner` ON `product_reviews` (`owner`);
CREATE TABLE `product_visits` (
	`token` text PRIMARY KEY NOT NULL,
	`visit` text NOT NULL,
	`started` integer NOT NULL,
	`person` text,
	FOREIGN KEY (`person`) REFERENCES `product_members`(`person`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `product_visits_visit_unique` ON `product_visits` (`visit`);
CREATE INDEX `product_visit_age` ON `product_visits` (`started`);
CREATE INDEX `product_visit_owner` ON `product_visits` (`person`);
CREATE TABLE `product_withdrawals` (
	`owner` text PRIMARY KEY NOT NULL,
	`requested` integer NOT NULL,
	FOREIGN KEY (`owner`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `product_withdrawal_age` ON `product_withdrawals` (`requested`);
ALTER TABLE `requests` ADD `funding` text;