CREATE TABLE `gateway_cohorts` (
	`signup_day` integer NOT NULL,
	`activity_day` integer NOT NULL,
	`active_owners` integer NOT NULL,
	`successful_requests` integer NOT NULL,
	PRIMARY KEY(`activity_day`, `signup_day`)
);

CREATE VIEW `gateway_key_totals` AS SELECT COUNT(*) AS issued, COUNT(DISTINCT k.reference_id) AS owners,
 COUNT(p.revoked) AS revoked, COUNT(*) FILTER (WHERE p.revoked IS NULL AND k.enabled=1) AS active
 FROM "apikey" k JOIN "key_policy" p ON p.id=k.id;