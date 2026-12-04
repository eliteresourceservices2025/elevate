CREATE TABLE "talent"."pool_event_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"applicant_id" uuid NOT NULL,
	"from_outcome" text,
	"to_outcome" text NOT NULL,
	"remark" text,
	"by_user_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "talent"."pool_event_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "talent"."pool_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"applicant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"minutes" integer DEFAULT 30 NOT NULL,
	"interviewer_user_id" uuid,
	"client_id" uuid,
	"location" text,
	"outcome" text DEFAULT 'scheduled' NOT NULL,
	"remarks" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pool_events_kind_chk" CHECK ("talent"."pool_events"."kind" in ('initial_interview','system_check','client_interview')),
	CONSTRAINT "pool_events_minutes_chk" CHECK ("talent"."pool_events"."minutes" between 5 and 480),
	CONSTRAINT "pool_events_client_chk" CHECK ("talent"."pool_events"."client_id" is null or "talent"."pool_events"."kind" = 'client_interview'),
	CONSTRAINT "pool_events_outcome_chk" CHECK ("talent"."pool_events"."outcome" in ('scheduled','confirmed','no_show','rescheduled','cancelled') or ("talent"."pool_events"."kind" = 'system_check' and "talent"."pool_events"."outcome" in ('sc_pass','sc_needs_upgrade','sc_mac')) or ("talent"."pool_events"."kind" <> 'system_check' and "talent"."pool_events"."outcome" in ('pass','fail')))
);
--> statement-breakpoint
ALTER TABLE "talent"."pool_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "talent"."pool_follow_ups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"applicant_id" uuid NOT NULL,
	"about" text NOT NULL,
	"channel" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text,
	"by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pool_follow_ups_about_chk" CHECK ("talent"."pool_follow_ups"."about" in ('vr','portfolio','system_check','availability','documents','other')),
	CONSTRAINT "pool_follow_ups_channel_chk" CHECK ("talent"."pool_follow_ups"."channel" in ('email','sms','whatsapp','call'))
);
--> statement-breakpoint
ALTER TABLE "talent"."pool_follow_ups" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "talent"."pool_event_history" ADD CONSTRAINT "pool_event_history_event_id_pool_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "talent"."pool_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_event_history" ADD CONSTRAINT "pool_event_history_applicant_id_pool_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "talent"."pool_applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_event_history" ADD CONSTRAINT "pool_event_history_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_events" ADD CONSTRAINT "pool_events_applicant_id_pool_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "talent"."pool_applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_events" ADD CONSTRAINT "pool_events_interviewer_user_id_users_id_fk" FOREIGN KEY ("interviewer_user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_events" ADD CONSTRAINT "pool_events_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "core"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_events" ADD CONSTRAINT "pool_events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_follow_ups" ADD CONSTRAINT "pool_follow_ups_applicant_id_pool_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "talent"."pool_applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_follow_ups" ADD CONSTRAINT "pool_follow_ups_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pool_event_history_event_idx" ON "talent"."pool_event_history" USING btree ("event_id","at");--> statement-breakpoint
CREATE INDEX "pool_event_history_applicant_idx" ON "talent"."pool_event_history" USING btree ("applicant_id");--> statement-breakpoint
CREATE INDEX "pool_events_starts_idx" ON "talent"."pool_events" USING btree ("starts_at");--> statement-breakpoint
CREATE INDEX "pool_events_applicant_idx" ON "talent"."pool_events" USING btree ("applicant_id","starts_at");--> statement-breakpoint
CREATE INDEX "pool_follow_ups_applicant_idx" ON "talent"."pool_follow_ups" USING btree ("applicant_id","at");