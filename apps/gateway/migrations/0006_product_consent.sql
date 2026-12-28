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
CREATE TABLE `product_removals` (
	`reference` text PRIMARY KEY NOT NULL,
	`requested` integer NOT NULL
);

CREATE INDEX `product_erasure` ON `product_removals` (`requested`);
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