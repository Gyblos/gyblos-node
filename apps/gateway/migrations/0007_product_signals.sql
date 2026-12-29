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

CREATE TABLE `product_paths` (
	`owner` text PRIMARY KEY NOT NULL,
	`byok` integer,
	`network` integer,
	`managed` integer,
	FOREIGN KEY (`owner`) REFERENCES `product_members`(`owner`) ON UPDATE no action ON DELETE cascade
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