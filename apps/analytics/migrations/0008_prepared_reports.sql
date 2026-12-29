CREATE TABLE `prepared_reports` (
	`days` integer PRIMARY KEY NOT NULL,
	`lease` text NOT NULL,
	`claimed` integer NOT NULL,
	`checked` integer,
	`policy` text,
	`payload` text
);
