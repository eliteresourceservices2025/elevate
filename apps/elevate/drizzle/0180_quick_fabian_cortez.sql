CREATE TABLE "ops"."support_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"low_hours" smallint DEFAULT 72 NOT NULL,
	"normal_hours" smallint DEFAULT 24 NOT NULL,
	"high_hours" smallint DEFAULT 4 NOT NULL,
	"urgent_hours" smallint DEFAULT 1 NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_settings_single_chk" CHECK ("ops"."support_settings"."id" = 1),
	CONSTRAINT "support_settings_hours_chk" CHECK ("ops"."support_settings"."low_hours" between 1 and 720 and "ops"."support_settings"."normal_hours" between 1 and 720 and "ops"."support_settings"."high_hours" between 1 and 720 and "ops"."support_settings"."urgent_hours" between 1 and 720)
);
--> statement-breakpoint
ALTER TABLE "ops"."support_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."support_ticket_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"actor_user_id" uuid,
	"kind" text NOT NULL,
	"from_value" text,
	"to_value" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_ticket_events_kind_chk" CHECK ("ops"."support_ticket_events"."kind" in ('created','status','priority','category','assignee','correction'))
);
--> statement-breakpoint
ALTER TABLE "ops"."support_ticket_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."support_ticket_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid,
	"uploaded_by" uuid NOT NULL,
	"bucket" text DEFAULT 'support-files' NOT NULL,
	"storage_path" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer,
	"sha256" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"purged_at" timestamp with time zone,
	CONSTRAINT "support_ticket_files_mime_chk" CHECK ("ops"."support_ticket_files"."mime" in ('image/jpeg','image/png')),
	CONSTRAINT "support_ticket_files_bucket_chk" CHECK ("ops"."support_ticket_files"."bucket" in ('support-files','employee-docs'))
);
--> statement-breakpoint
ALTER TABLE "ops"."support_ticket_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."support_ticket_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"kind" text DEFAULT 'reply' NOT NULL,
	"body_enc" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_ticket_messages_kind_chk" CHECK ("ops"."support_ticket_messages"."kind" in ('reply','internal_note'))
);
--> statement-breakpoint
ALTER TABLE "ops"."support_ticket_messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."support_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "ops"."support_tickets_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1001 CACHE 1),
	"requester_user_id" uuid NOT NULL,
	"employee_id" uuid,
	"category" text NOT NULL,
	"route" text NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"subject_enc" text NOT NULL,
	"body_enc" text NOT NULL,
	"work_date" date,
	"assignee_user_id" uuid,
	"correction_id" uuid,
	"first_reply_due_at" timestamp with time zone NOT NULL,
	"first_replied_at" timestamp with time zone,
	"overdue_notified_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"legacy_type" text,
	"legacy_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_tickets_category_chk" CHECK ("ops"."support_tickets"."category" in ('hours','tracker_app','device','internet_power','sign_in','other')),
	CONSTRAINT "support_tickets_route_chk" CHECK ("ops"."support_tickets"."route" in ('lead','desk')),
	CONSTRAINT "support_tickets_priority_chk" CHECK ("ops"."support_tickets"."priority" in ('low','normal','high','urgent')),
	CONSTRAINT "support_tickets_status_chk" CHECK ("ops"."support_tickets"."status" in ('new','open','waiting_on_requester','resolved','closed')),
	CONSTRAINT "support_tickets_resolved_chk" CHECK (("ops"."support_tickets"."resolved_at" is not null) = ("ops"."support_tickets"."status" in ('resolved','closed'))),
	CONSTRAINT "support_tickets_closed_chk" CHECK (("ops"."support_tickets"."closed_at" is not null) = ("ops"."support_tickets"."status" = 'closed'))
);
--> statement-breakpoint
ALTER TABLE "ops"."support_tickets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "core"."users" ADD COLUMN "is_support_agent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ops"."support_settings" ADD CONSTRAINT "support_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."support_ticket_events" ADD CONSTRAINT "support_ticket_events_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "ops"."support_tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."support_ticket_events" ADD CONSTRAINT "support_ticket_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."support_ticket_files" ADD CONSTRAINT "support_ticket_files_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "ops"."support_tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."support_ticket_files" ADD CONSTRAINT "support_ticket_files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "ops"."support_tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."support_tickets" ADD CONSTRAINT "support_tickets_requester_user_id_users_id_fk" FOREIGN KEY ("requester_user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."support_tickets" ADD CONSTRAINT "support_tickets_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "core"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."support_tickets" ADD CONSTRAINT "support_tickets_assignee_user_id_users_id_fk" FOREIGN KEY ("assignee_user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."support_tickets" ADD CONSTRAINT "support_tickets_correction_id_clock_corrections_id_fk" FOREIGN KEY ("correction_id") REFERENCES "time"."clock_corrections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_ticket_events_idx" ON "ops"."support_ticket_events" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "support_ticket_files_path_idx" ON "ops"."support_ticket_files" USING btree ("bucket","storage_path");--> statement-breakpoint
CREATE INDEX "support_ticket_files_ticket_idx" ON "ops"."support_ticket_files" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "support_ticket_messages_idx" ON "ops"."support_ticket_messages" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "support_tickets_number_idx" ON "ops"."support_tickets" USING btree ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "support_tickets_legacy_idx" ON "ops"."support_tickets" USING btree ("legacy_type","legacy_id");--> statement-breakpoint
CREATE INDEX "support_tickets_requester_idx" ON "ops"."support_tickets" USING btree ("requester_user_id","created_at");--> statement-breakpoint
CREATE INDEX "support_tickets_status_idx" ON "ops"."support_tickets" USING btree ("status","first_reply_due_at");--> statement-breakpoint
CREATE INDEX "support_tickets_assignee_idx" ON "ops"."support_tickets" USING btree ("assignee_user_id","status");