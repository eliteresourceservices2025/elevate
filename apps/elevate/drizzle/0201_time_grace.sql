ALTER TABLE "time"."attendance_days" ADD COLUMN "actual_first_in" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "time"."attendance_days" ADD COLUMN "actual_last_out" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "time"."attendance_days" ADD COLUMN "actual_worked_minutes" integer;--> statement-breakpoint
ALTER TABLE "time"."attendance_days" ADD COLUMN "grace_minutes" integer;--> statement-breakpoint
ALTER TABLE "time"."attendance_days" ADD COLUMN "actual_break_minutes" integer;--> statement-breakpoint
ALTER TABLE "time"."hours_settings" ADD COLUMN "time_rules_from" date;--> statement-breakpoint
-- The grace and billable timesheet rules start the day this migration runs (company zone); earlier days keep the old calculation.
INSERT INTO "time"."hours_settings" ("id", "time_rules_from") VALUES (1, (now() at time zone 'America/Phoenix')::date)
ON CONFLICT ("id") DO UPDATE SET "time_rules_from" = excluded."time_rules_from";