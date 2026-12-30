ALTER TABLE `requests` ADD `byok_operation` text;
CREATE UNIQUE INDEX `requests_byok_operation` ON `requests` (`byok_operation`) WHERE "requests"."byok_operation" IS NOT NULL;