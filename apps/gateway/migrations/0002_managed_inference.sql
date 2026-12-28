CREATE TABLE `managed_calls` (
	`id` text PRIMARY KEY NOT NULL,
	`operation` text NOT NULL,
	`owner` text NOT NULL,
	`key_id` text NOT NULL,
	`seller` text NOT NULL,
	`alias` text NOT NULL,
	`model` text NOT NULL,
	`transport` text NOT NULL,
	`input_rate` text NOT NULL,
	`output_rate` text NOT NULL,
	`max_input` integer NOT NULL,
	`max_output` integer NOT NULL,
	`ceiling` integer NOT NULL,
	`created` integer NOT NULL,
	`review` integer NOT NULL,
	`resolved` integer,
	`cost` integer,
	`input` integer,
	`output` integer,
	`approved` text,
	`cumulative` text,
	`deposit` text,
	`batch_id` text,
	FOREIGN KEY (`owner`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);

CREATE UNIQUE INDEX `managed_calls_operation_unique` ON `managed_calls` (`operation`);
CREATE INDEX `managed_seller_active` ON `managed_calls` (`seller`,`resolved`,`review`);
CREATE INDEX `managed_unresolved` ON `managed_calls` (`resolved`,`review`);
CREATE INDEX `managed_owner` ON `managed_calls` (`owner`,`created`);
ALTER TABLE `key_policy` ADD `managed` integer DEFAULT false NOT NULL;