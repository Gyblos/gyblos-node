CREATE TABLE `product_reviews` (
	`id` text NOT NULL,
	`owner` text NOT NULL,
	`reason` text NOT NULL,
	`created` integer NOT NULL,
	PRIMARY KEY(`id`, `reason`),
	FOREIGN KEY (`id`) REFERENCES `credit_orders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner`) REFERENCES `product_members`(`owner`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `product_review_time` ON `product_reviews` (`created`);
CREATE INDEX `product_review_owner` ON `product_reviews` (`owner`);