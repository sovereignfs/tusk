CREATE TABLE `content_key` (
	`scope` text NOT NULL,
	`scope_id` text NOT NULL,
	`account_id` text NOT NULL,
	`epoch` integer NOT NULL,
	`record` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`scope`, `scope_id`, `account_id`)
);
--> statement-breakpoint
CREATE INDEX `content_key_account_idx` ON `content_key` (`account_id`);--> statement-breakpoint
ALTER TABLE `board` ADD `key_epoch` integer;--> statement-breakpoint
ALTER TABLE `workspace` ADD `key_epoch` integer;