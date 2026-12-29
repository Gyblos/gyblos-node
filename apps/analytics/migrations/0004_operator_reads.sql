CREATE TABLE `analytics_reads` (
	`id` integer PRIMARY KEY NOT NULL,
	`operator` text NOT NULL,
	`accessed` integer NOT NULL
);

CREATE INDEX `reads_expiry` ON `analytics_reads` (`accessed`);