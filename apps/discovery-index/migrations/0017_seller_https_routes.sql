DROP INDEX `discovery_presence_listing`;
ALTER TABLE `discovery_presence` ADD `https_proof` text;
ALTER TABLE `discovery_presence` ADD `https_sequence` integer;
CREATE INDEX `discovery_presence_listing` ON `discovery_presence` (`node_id`,`catalog_digest`,`issued_at`,`expires_at`,`sequence`,`https_sequence`);