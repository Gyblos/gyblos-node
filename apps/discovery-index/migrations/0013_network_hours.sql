CREATE TABLE `discovery_network_hours` (
	`hour` integer PRIMARY KEY NOT NULL,
	`node_slots` integer NOT NULL,
	`peak` integer NOT NULL,
	`covered_slots` integer NOT NULL
);
