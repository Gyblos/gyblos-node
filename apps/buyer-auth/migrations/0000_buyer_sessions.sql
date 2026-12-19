CREATE TABLE `buyer_challenges` (
	`digest` text PRIMARY KEY NOT NULL,
	`node` text NOT NULL,
	`code` text NOT NULL,
	`interval` integer NOT NULL,
	`next` integer NOT NULL,
	`expiry` integer NOT NULL
);

CREATE INDEX `buyer_challenge_expiry` ON `buyer_challenges` (`expiry`);
CREATE TABLE `buyer_sessions` (
	`digest` text PRIMARY KEY NOT NULL,
	`node` text NOT NULL,
	`account` text NOT NULL,
	`expiry` integer NOT NULL
);

CREATE INDEX `buyer_sessions_account` ON `buyer_sessions` (`account`);
CREATE INDEX `buyer_sessions_expiry` ON `buyer_sessions` (`expiry`);