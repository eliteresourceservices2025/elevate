CREATE TABLE "talent"."pool_share_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"share_id" uuid NOT NULL,
	"applicant_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"resume_file_id" uuid,
	"video_file_id" uuid,
	"added_by" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "talent"."pool_share_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "talent"."pool_share_responses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"share_id" uuid NOT NULL,
	"applicant_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"note" text,
	"responder_name" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pool_share_responses_decision_chk" CHECK ("talent"."pool_share_responses"."decision" in ('interview','not_fit'))
);
--> statement-breakpoint
ALTER TABLE "talent"."pool_share_responses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "talent"."pool_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"client_id" uuid,
	"client_label" text,
	"token_hash" text NOT NULL,
	"show_contact" boolean DEFAULT true NOT NULL,
	"message" text,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_viewed_at" timestamp with time zone,
	"view_count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "talent"."pool_shares" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "talent"."pool_share_items" ADD CONSTRAINT "pool_share_items_share_id_pool_shares_id_fk" FOREIGN KEY ("share_id") REFERENCES "talent"."pool_shares"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_share_items" ADD CONSTRAINT "pool_share_items_applicant_id_pool_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "talent"."pool_applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_share_items" ADD CONSTRAINT "pool_share_items_resume_file_id_pool_files_id_fk" FOREIGN KEY ("resume_file_id") REFERENCES "talent"."pool_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_share_items" ADD CONSTRAINT "pool_share_items_video_file_id_pool_files_id_fk" FOREIGN KEY ("video_file_id") REFERENCES "talent"."pool_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_share_items" ADD CONSTRAINT "pool_share_items_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_share_responses" ADD CONSTRAINT "pool_share_responses_share_id_pool_shares_id_fk" FOREIGN KEY ("share_id") REFERENCES "talent"."pool_shares"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_share_responses" ADD CONSTRAINT "pool_share_responses_applicant_id_pool_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "talent"."pool_applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_shares" ADD CONSTRAINT "pool_shares_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "core"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_shares" ADD CONSTRAINT "pool_shares_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pool_share_items_active_idx" ON "talent"."pool_share_items" USING btree ("share_id","applicant_id") WHERE "talent"."pool_share_items"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "pool_share_items_applicant_idx" ON "talent"."pool_share_items" USING btree ("applicant_id");--> statement-breakpoint
CREATE INDEX "pool_share_responses_share_idx" ON "talent"."pool_share_responses" USING btree ("share_id","applicant_id","at");--> statement-breakpoint
CREATE INDEX "pool_share_responses_applicant_idx" ON "talent"."pool_share_responses" USING btree ("applicant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pool_shares_token_idx" ON "talent"."pool_shares" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "pool_shares_created_idx" ON "talent"."pool_shares" USING btree ("created_at");