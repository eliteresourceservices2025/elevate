CREATE TABLE "talent"."pool_applicants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"full_name" text NOT NULL,
	"email" text,
	"phone" text,
	"location" text,
	"positions" text,
	"source" text,
	"source_detail" text,
	"status" text DEFAULT 'pending_vr' NOT NULL,
	"bsn_rn" boolean DEFAULT false NOT NULL,
	"disc_done" boolean DEFAULT false NOT NULL,
	"offer_note" text,
	"available" boolean,
	"availability_checked_at" timestamp with time zone,
	"notes" text,
	"consent_at" timestamp with time zone,
	"consent_by" uuid,
	"consent_method" text,
	"consent_expires_at" timestamp with time zone,
	"candidate_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"anonymized_at" timestamp with time zone,
	CONSTRAINT "pool_applicants_status_chk" CHECK ("talent"."pool_applicants"."status" in ('active_pool','pending_vr','pending_portfolio','pending_system_check','withdrew','failed_client_interview','hired','not_qualified')),
	CONSTRAINT "pool_applicants_source_chk" CHECK ("talent"."pool_applicants"."source" is null or "talent"."pool_applicants"."source" in ('jobstreet','facebook','referral','email','careers_page','talenthr','indeed','linkedin','other')),
	CONSTRAINT "pool_applicants_consent_chk" CHECK (("talent"."pool_applicants"."consent_at" is null and "talent"."pool_applicants"."consent_by" is null and "talent"."pool_applicants"."consent_method" is null and "talent"."pool_applicants"."consent_expires_at" is null) or ("talent"."pool_applicants"."consent_at" is not null and "talent"."pool_applicants"."consent_method" is not null and "talent"."pool_applicants"."consent_method" in ('phone','email','chat','in_person','careers_form') and "talent"."pool_applicants"."consent_expires_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "talent"."pool_applicants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "talent"."pool_folder_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"folder_id" uuid NOT NULL,
	"applicant_id" uuid NOT NULL,
	"added_by" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "talent"."pool_folder_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "talent"."pool_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"client_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "talent"."pool_folders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "talent"."pool_status_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"applicant_id" uuid NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"by_user_id" uuid,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "talent"."pool_status_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "talent"."pool_applicants" ADD CONSTRAINT "pool_applicants_consent_by_users_id_fk" FOREIGN KEY ("consent_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_applicants" ADD CONSTRAINT "pool_applicants_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_folder_members" ADD CONSTRAINT "pool_folder_members_folder_id_pool_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "talent"."pool_folders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_folder_members" ADD CONSTRAINT "pool_folder_members_applicant_id_pool_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "talent"."pool_applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_folder_members" ADD CONSTRAINT "pool_folder_members_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_folders" ADD CONSTRAINT "pool_folders_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "core"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_folders" ADD CONSTRAINT "pool_folders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_status_history" ADD CONSTRAINT "pool_status_history_applicant_id_pool_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "talent"."pool_applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_status_history" ADD CONSTRAINT "pool_status_history_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pool_applicants_email_idx" ON "talent"."pool_applicants" USING btree (lower("email")) WHERE "talent"."pool_applicants"."archived_at" is null and "talent"."pool_applicants"."anonymized_at" is null and "talent"."pool_applicants"."email" is not null;--> statement-breakpoint
CREATE INDEX "pool_applicants_status_idx" ON "talent"."pool_applicants" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "pool_applicants_name_idx" ON "talent"."pool_applicants" USING btree (lower("full_name"));--> statement-breakpoint
CREATE UNIQUE INDEX "pool_folder_members_active_idx" ON "talent"."pool_folder_members" USING btree ("folder_id","applicant_id") WHERE "talent"."pool_folder_members"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "pool_folder_members_applicant_idx" ON "talent"."pool_folder_members" USING btree ("applicant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pool_folders_name_idx" ON "talent"."pool_folders" USING btree (lower("name")) WHERE "talent"."pool_folders"."archived_at" is null;--> statement-breakpoint
CREATE INDEX "pool_status_history_applicant_idx" ON "talent"."pool_status_history" USING btree ("applicant_id","at");