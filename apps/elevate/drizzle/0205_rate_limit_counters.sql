CREATE TABLE "ops"."rate_limit_counters" (
	"policy" text NOT NULL,
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limit_counters_policy_key_window_start_pk" PRIMARY KEY("policy","key","window_start")
);
--> statement-breakpoint
ALTER TABLE "ops"."rate_limit_counters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "rate_limit_counters_window_idx" ON "ops"."rate_limit_counters" USING btree ("window_start");
--> statement-breakpoint
ALTER TABLE "ops"."rate_limit_counters" SET UNLOGGED;