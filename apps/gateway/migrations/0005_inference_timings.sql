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
