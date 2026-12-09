CREATE TABLE "ops"."service_limits" (
	"service" text NOT NULL,
	"metric" text NOT NULL,
	"limit_value" numeric(14, 2) NOT NULL,
	"warn_percent" integer DEFAULT 80 NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_limits_service_metric_pk" PRIMARY KEY("service","metric"),
	CONSTRAINT "service_limits_warn_chk" CHECK ("ops"."service_limits"."warn_percent" between 10 and 100),
	CONSTRAINT "service_limits_value_chk" CHECK ("ops"."service_limits"."limit_value" > 0)
);
--> statement-breakpoint
ALTER TABLE "ops"."service_limits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."service_usage_counters" (
	"service" text NOT NULL,
	"metric" text NOT NULL,
	"period" date NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "service_usage_counters_service_metric_period_pk" PRIMARY KEY("service","metric","period")
);
--> statement-breakpoint
ALTER TABLE "ops"."service_usage_counters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."service_usage_entries" (
	"service" text NOT NULL,
	"metric" text NOT NULL,
	"period" date NOT NULL,
	"kind" text NOT NULL,
	"value" numeric(16, 2) NOT NULL,
	"entered_by" uuid,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_usage_entries_service_metric_period_kind_pk" PRIMARY KEY("service","metric","period","kind"),
	CONSTRAINT "service_usage_kind_chk" CHECK ("ops"."service_usage_entries"."kind" in ('manual','snapshot')),
	CONSTRAINT "service_usage_value_chk" CHECK ("ops"."service_usage_entries"."value" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ops"."service_usage_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ops"."service_limits" ADD CONSTRAINT "service_limits_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."service_usage_entries" ADD CONSTRAINT "service_usage_entries_entered_by_users_id_fk" FOREIGN KEY ("entered_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "service_usage_counters_period_idx" ON "ops"."service_usage_counters" USING btree ("period");