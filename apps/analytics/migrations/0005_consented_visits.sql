CREATE TABLE `analytics_forgotten` (
	`reference` text PRIMARY KEY NOT NULL,
	`removed` integer NOT NULL
);

CREATE INDEX `forgotten_expiry` ON `analytics_forgotten` (`removed`);
ALTER TABLE `analytics_intents` ADD `visit` text;
CREATE INDEX `intents_visit` ON `analytics_intents` (`visit`);
CREATE INDEX `facts_owner` ON `analytics_facts` (`owner`);