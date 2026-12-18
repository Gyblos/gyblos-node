CREATE TABLE `credit_claims` (
	`github_user_id` integer PRIMARY KEY NOT NULL,
	`grant_id` text NOT NULL,
	`claimed_day` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`grant_id`) REFERENCES `credit_grants`(`id`) ON UPDATE no action ON DELETE no action
);

CREATE TABLE `credit_daily_claims` (
	`day` text PRIMARY KEY NOT NULL,
	`claims` integer NOT NULL
);

CREATE TABLE `credit_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`buyer` text NOT NULL,
	`budget_tokens` integer NOT NULL,
	`remaining_tokens` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL
);

CREATE TABLE `credit_reservations` (
	`id` text PRIMARY KEY NOT NULL,
	`grant_id` text NOT NULL,
	`seller` text NOT NULL,
	`reserved_tokens` integer NOT NULL,
	`actual_tokens` integer,
	`state` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`grant_id`) REFERENCES `credit_grants`(`id`) ON UPDATE no action ON DELETE no action
);

CREATE INDEX `credit_reservations_by_grant` ON `credit_reservations` (`grant_id`);