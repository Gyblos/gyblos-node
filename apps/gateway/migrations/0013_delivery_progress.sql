ALTER TABLE `product_progress` ADD `position` integer DEFAULT 0 NOT NULL;
ALTER TABLE `product_progress` ADD `scan_start` integer;
ALTER TABLE `product_progress` ADD `scanned` integer;
ALTER TABLE `product_progress` ADD `gap` integer;