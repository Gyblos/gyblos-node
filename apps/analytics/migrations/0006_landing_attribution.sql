CREATE TABLE `analytics_landings` (
	`id` text PRIMARY KEY NOT NULL,
	`received` integer NOT NULL,
	`source` text NOT NULL,
	`referrer` text NOT NULL,
	`campaign` text NOT NULL,
	`language` text NOT NULL,
	`ticket` text,
	`clicked` integer,
	`arrived` integer,
	`visit` text
);

CREATE UNIQUE INDEX `analytics_landings_ticket_unique` ON `analytics_landings` (`ticket`);
CREATE INDEX `landings_expiry` ON `analytics_landings` (`received`);
CREATE INDEX `landings_visit` ON `analytics_landings` (`visit`);