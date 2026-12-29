CREATE TABLE `analytics_facts` (
	`version` integer NOT NULL,
	`name` text NOT NULL,
	`occurred` integer NOT NULL,
	`received` integer NOT NULL,
	`operation` text NOT NULL,
	`owner` text NOT NULL,
	PRIMARY KEY(`name`, `operation`)
);

CREATE UNIQUE INDEX `one_signup_per_owner` ON `analytics_facts` (`owner`) WHERE "analytics_facts"."name" = 'signup_completed';
CREATE INDEX `facts_expiry` ON `analytics_facts` (`received`);
CREATE INDEX `facts_window` ON `analytics_facts` (`occurred`);
CREATE TABLE `analytics_intents` (
	`version` integer NOT NULL,
	`name` text NOT NULL,
	`occurred` integer NOT NULL,
	`received` integer NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`dimension` text NOT NULL
);

CREATE INDEX `intents_expiry` ON `analytics_intents` (`received`);
CREATE INDEX `intents_window` ON `analytics_intents` (`occurred`);