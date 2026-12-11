CREATE TABLE "time"."jibble_retirement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"retired" boolean NOT NULL,
	"reason" text NOT NULL,
	"set_by" uuid NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jibble_retirement_reason_chk" CHECK ("time"."jibble_retirement"."reason" in ('switched','bulk','jibble_clock'))
);
--> statement-breakpoint
ALTER TABLE "time"."jibble_retirement" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "time"."jibble_link_log" DROP CONSTRAINT "jibble_link_log_source_chk";--> statement-breakpoint
ALTER TABLE "time"."jibble_retirement" ADD CONSTRAINT "jibble_retirement_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "core"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jibble_retirement_employee_idx" ON "time"."jibble_retirement" USING btree ("employee_id","set_at");--> statement-breakpoint
ALTER TABLE "time"."jibble_link_log" ADD CONSTRAINT "jibble_link_log_source_chk" CHECK ("time"."jibble_link_log"."source" in ('event','repair','retire'));--> statement-breakpoint
-- Whether Jibble is turned off for a person is a record of who decided it: nobody can edit or remove a row, even with direct database access.
-- A change is a newer row.
CREATE OR REPLACE FUNCTION time.reject_jibble_retirement_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'time.jibble_retirement is append-only';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER jibble_retirement_no_update_delete
  BEFORE UPDATE OR DELETE ON time.jibble_retirement
  FOR EACH ROW EXECUTE FUNCTION time.reject_jibble_retirement_change();
--> statement-breakpoint
CREATE TRIGGER jibble_retirement_no_truncate
  BEFORE TRUNCATE ON time.jibble_retirement
  FOR EACH STATEMENT EXECUTE FUNCTION time.reject_jibble_retirement_change();
