-- nodefony:migration format=1
CREATE TABLE `delivery_unsubscribe` (
	`key` text PRIMARY KEY NOT NULL,
	`channel` text(32) NOT NULL,
	`recipient` text(254) NOT NULL,
	`topic` text(64) NOT NULL,
	`source` text(16) NOT NULL,
	`messageId` text(64),
	`createdAt` integer NOT NULL,
	CONSTRAINT "delivery_unsubscribe_key_len" CHECK(length(rtrim("key", ' ')) = 64),
	CONSTRAINT "delivery_unsubscribe_channel_len" CHECK(length("channel") <= 32),
	CONSTRAINT "delivery_unsubscribe_recipient_len" CHECK(length("recipient") <= 254),
	CONSTRAINT "delivery_unsubscribe_topic_len" CHECK(length("topic") <= 64),
	CONSTRAINT "delivery_unsubscribe_source_len" CHECK(length("source") <= 16),
	CONSTRAINT "delivery_unsubscribe_messageId_len" CHECK(length("messageId") <= 64)
);
