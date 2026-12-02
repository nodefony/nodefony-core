-- nodefony:migration format=1
CREATE TABLE "delivery_outbox" (
	"messageId" text PRIMARY KEY NOT NULL,
	"queue" text NOT NULL,
	"formatVersion" integer NOT NULL,
	"attempt" integer NOT NULL,
	"dueAt" bigint NOT NULL,
	"createdAt" bigint NOT NULL,
	"body" jsonb,
	"claimedBy" text,
	"leaseUntil" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "delivery_outbox_queue_lease_idx" ON "delivery_outbox" USING btree ("queue","leaseUntil");