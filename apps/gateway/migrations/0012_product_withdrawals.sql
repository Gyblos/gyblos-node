CREATE TABLE `product_withdrawals` (
	`owner` text PRIMARY KEY NOT NULL,
	`requested` integer NOT NULL,
	FOREIGN KEY (`owner`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `product_withdrawal_age` ON `product_withdrawals` (`requested`);