-- nodefony:migration format=1
CREATE TABLE `delivery_unsubscribe` (
	`key` char(64) NOT NULL,
	`channel` varchar(32) NOT NULL,
	`recipient` varchar(254) NOT NULL,
	`topic` varchar(64) NOT NULL,
	`source` varchar(16) NOT NULL,
	`messageId` varchar(64),
	`createdAt` bigint NOT NULL,
	CONSTRAINT `delivery_unsubscribe_key` PRIMARY KEY(`key`),
	CONSTRAINT `delivery_unsubscribe_key_len` CHECK(char_length(`key`) = 64)
);
