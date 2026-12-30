CREATE TABLE `analytics_accounts` (
	`owner` text PRIMARY KEY NOT NULL,
	`covered` integer NOT NULL,
	`signup` integer NOT NULL,
	`signup_day` integer NOT NULL
);

CREATE INDEX `accounts_cohort` ON `analytics_accounts` (`signup_day`);
CREATE TABLE `analytics_activity` (
	`owner` text NOT NULL,
	`day` integer NOT NULL,
	`first` integer NOT NULL,
	`last` integer NOT NULL,
	PRIMARY KEY(`owner`, `day`)
);

CREATE INDEX `activity_expiry` ON `analytics_activity` (`day`);
CREATE TABLE `analytics_cohorts` (
	`signup_day` integer PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`through` integer NOT NULL,
	`signups` integer NOT NULL,
	`incomplete` integer NOT NULL,
	`activated` integer NOT NULL,
	`activation_eligible` integer NOT NULL,
	`paid` integer NOT NULL,
	`paid_eligible` integer NOT NULL,
	`repeated` integer NOT NULL,
	`repeat_eligible` integer NOT NULL,
	`retained_d1` integer NOT NULL,
	`eligible_d1` integer NOT NULL,
	`retained_d7` integer NOT NULL,
	`eligible_d7` integer NOT NULL,
	`retained_d30` integer NOT NULL,
	`eligible_d30` integer NOT NULL
);

CREATE TABLE `analytics_credits` (
	`operation` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`credited` integer NOT NULL
);

CREATE INDEX `credits_order` ON `analytics_credits` (`owner`,`credited`,`operation`);
CREATE INDEX `credits_expiry` ON `analytics_credits` (`credited`);
CREATE TABLE `analytics_pending` (
	`signup_day` integer PRIMARY KEY NOT NULL,
	`due` integer NOT NULL
);

CREATE INDEX `pending_deadline` ON `analytics_pending` (`due`,`signup_day`);
CREATE INDEX `credits_by_owner` ON `analytics_facts` (`owner`,`occurred`,`operation`) WHERE "analytics_facts"."name" = 'topup_credited';