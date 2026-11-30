CREATE TABLE "ops"."board_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"date_label" text NOT NULL,
	"content_enc" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "board_templates_name_chk" CHECK (length("ops"."board_templates"."name") between 3 and 80),
	CONSTRAINT "board_templates_description_chk" CHECK (length("ops"."board_templates"."description") <= 300),
	CONSTRAINT "board_templates_date_label_chk" CHECK (length("ops"."board_templates"."date_label") between 1 and 40)
);
--> statement-breakpoint
ALTER TABLE "ops"."board_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ops"."board_templates" ADD CONSTRAINT "board_templates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "board_templates_live_name_idx" ON "ops"."board_templates" USING btree (lower("name")) WHERE "ops"."board_templates"."archived_at" is null;