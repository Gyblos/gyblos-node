CREATE TABLE `operator_snapshot` (
	`id` integer PRIMARY KEY NOT NULL,
	`checked` integer NOT NULL,
	`totals` text NOT NULL
);

CREATE INDEX `claims_by_grant` ON `credit_claims` (`grant_id`);
CREATE VIEW `credit_usage_totals` AS SELECT
 COALESCE(SUM(budget_usd_micros),0) AS budget,
 COALESCE(SUM(remaining_usd_micros),0) AS remaining,
 (SELECT COALESCE(SUM(reserved_usd_micros),0) FROM "credit_reservations" WHERE state='reserved') AS reserved,
 (SELECT COALESCE(SUM(actual_usd_micros),0) FROM "credit_reservations" WHERE state='reported') AS consumed
 FROM "credit_grants";