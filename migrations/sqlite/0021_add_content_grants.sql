CREATE TABLE `content_grant` (
	`scope` text NOT NULL,
	`scope_id` text NOT NULL,
	`account_id` text NOT NULL,
	`from_account_id` text NOT NULL,
	`epoch` integer NOT NULL,
	`record` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`scope`, `scope_id`, `account_id`)
);
--> statement-breakpoint
CREATE INDEX `content_grant_account_idx` ON `content_grant` (`account_id`);--> statement-breakpoint
CREATE INDEX `content_grant_from_idx` ON `content_grant` (`from_account_id`);--> statement-breakpoint
CREATE TABLE `content_link` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`scope_id` text NOT NULL,
	`account_id` text NOT NULL,
	`created_by` text NOT NULL,
	`epoch` integer NOT NULL,
	`record` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `content_link_account_idx` ON `content_link` (`account_id`);--> statement-breakpoint
CREATE INDEX `content_link_created_by_idx` ON `content_link` (`created_by`);--> statement-breakpoint
CREATE INDEX `content_link_scope_idx` ON `content_link` (`scope_id`);