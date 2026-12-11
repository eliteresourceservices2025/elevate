CREATE TABLE "time"."jibble_checklist" (
	"employee_id" uuid PRIMARY KEY NOT NULL,
	"removed_in_jibble_at" timestamp with time zone,
	"app_removed_at" timestamp with time zone,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "time"."jibble_checklist" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "time"."jibble_checklist" ADD CONSTRAINT "jibble_checklist_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "core"."employees"("id") ON DELETE no action ON UPDATE no action;