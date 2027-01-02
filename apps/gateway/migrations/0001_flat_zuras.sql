CREATE TABLE `credit_ledger` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`operation` text NOT NULL,
	`owner` text NOT NULL,
	`kind` text NOT NULL,
	`ref` text NOT NULL,
	`proof` text,
	`amount` integer NOT NULL,
	`available` integer NOT NULL,
	`held` integer NOT NULL,
	`created` integer NOT NULL,
	FOREIGN KEY (`owner`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);

CREATE UNIQUE INDEX `credit_ledger_operation_unique` ON `credit_ledger` (`operation`);
CREATE UNIQUE INDEX `credit_ledger_proof_unique` ON `credit_ledger` (`proof`);
CREATE INDEX `credit_ledger_owner` ON `credit_ledger` (`owner`,`seq`);
CREATE TABLE `credit_reviews` (
	`proof` text PRIMARY KEY NOT NULL,
	`owner` text,
	`created` integer NOT NULL,
	FOREIGN KEY (`owner`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);

CREATE INDEX `credit_reviews_owner` ON `credit_reviews` (`owner`);
CREATE TABLE `credit_orders` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`method` text NOT NULL,
	`cents` integer NOT NULL,
	`created` integer NOT NULL,
	`reference` text,
	`recipient` text,
	`checkout` text,
	`checked` integer,
	FOREIGN KEY (`owner`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);

CREATE UNIQUE INDEX `credit_orders_reference_unique` ON `credit_orders` (`reference`);
CREATE UNIQUE INDEX `credit_orders_checkout_unique` ON `credit_orders` (`checkout`);
CREATE INDEX `credit_orders_owner` ON `credit_orders` (`owner`,`created`);
CREATE INDEX `credit_orders_pending` ON `credit_orders` (`method`,`checked`,`created`);