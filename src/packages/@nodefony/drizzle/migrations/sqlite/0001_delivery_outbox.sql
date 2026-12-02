-- nodefony:migration format=1
CREATE TABLE `delivery_outbox` (
	`messageId` text PRIMARY KEY NOT NULL,
	`queue` text NOT NULL,
	`formatVersion` integer NOT NULL,
	`attempt` integer NOT NULL,
	`dueAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`body` text,
	`claimedBy` text,
	`leaseUntil` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `delivery_outbox_queue_lease_idx` ON `delivery_outbox` (`queue`,`leaseUntil`);