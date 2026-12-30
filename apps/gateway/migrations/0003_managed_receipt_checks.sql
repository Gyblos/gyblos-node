ALTER TABLE `managed_calls` ADD `checked` integer;
CREATE INDEX `managed_receipt_checks` ON `managed_calls` (`transport`,`resolved`,`checked`,`review`);