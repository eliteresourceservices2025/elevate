CREATE TABLE "talent"."pool_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"applicant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"bucket" text NOT NULL,
	"path" text NOT NULL,
	"file_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text DEFAULT '' NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"storage_removed_at" timestamp with time zone,
	CONSTRAINT "pool_files_kind_chk" CHECK ("talent"."pool_files"."kind" in ('resume','portfolio','video')),
	CONSTRAINT "pool_files_state_chk" CHECK ("talent"."pool_files"."state" in ('pending','active','archived','erased'))
);
--> statement-breakpoint
ALTER TABLE "talent"."pool_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "talent"."pool_files" ADD CONSTRAINT "pool_files_applicant_id_pool_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "talent"."pool_applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent"."pool_files" ADD CONSTRAINT "pool_files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pool_files_path_idx" ON "talent"."pool_files" USING btree ("path");--> statement-breakpoint
CREATE INDEX "pool_files_active_idx" ON "talent"."pool_files" USING btree ("applicant_id","kind") WHERE "talent"."pool_files"."state" = 'active';