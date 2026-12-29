CREATE TABLE `product_activities` (
	`owner` text NOT NULL,
	`day` integer NOT NULL,
	`kind` text NOT NULL,
	`total` integer NOT NULL,
	PRIMARY KEY(`owner`, `day`, `kind`),
	FOREIGN KEY (`owner`) REFERENCES `product_members`(`owner`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `product_activity_time` ON `product_activities` (`day`,`kind`);
CREATE TABLE `product_exits` (
	`id` text PRIMARY KEY NOT NULL,
	`reason` text NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `product_logins`(`id`) ON UPDATE no action ON DELETE cascade
);
