DROP INDEX `collector_observations_by_request`;
CREATE INDEX `collector_observations_by_request` ON `collector_observations` (`request_id`,`seller_node_id`);