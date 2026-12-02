-- nodefony:migration format=1
CREATE TABLE `delivery_outbox` (
	`messageId` varchar(512) NOT NULL,
	`queue` varchar(512) NOT NULL,
	`formatVersion` int NOT NULL,
	`attempt` int NOT NULL,
	`dueAt` bigint NOT NULL,
	`createdAt` bigint NOT NULL,
	`body` json,
	`claimedBy` text,
	`leaseUntil` bigint NOT NULL,
	CONSTRAINT `delivery_outbox_messageId` PRIMARY KEY(`messageId`)
);
--> statement-breakpoint
CREATE INDEX `delivery_outbox_queue_lease_idx` ON `delivery_outbox` (`queue`,`leaseUntil`);