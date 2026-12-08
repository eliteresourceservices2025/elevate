ALTER TABLE "time"."clock_events" DROP CONSTRAINT "clock_events_planned_chk";--> statement-breakpoint
ALTER TABLE "time"."clock_events" ADD COLUMN "break_piece_minutes" smallint;--> statement-breakpoint
ALTER TABLE "time"."clock_events" ADD CONSTRAINT "clock_events_piece_chk" CHECK ("time"."clock_events"."break_piece_minutes" is null or ("time"."clock_events"."type" = 'break_start' and "time"."clock_events"."break_piece_minutes" in (15, 30, 60) and "time"."clock_events"."planned_break_minutes" <= "time"."clock_events"."break_piece_minutes"));--> statement-breakpoint
ALTER TABLE "time"."clock_events" ADD CONSTRAINT "clock_events_planned_chk" CHECK ("time"."clock_events"."planned_break_minutes" is null or ("time"."clock_events"."type" = 'break_start' and "time"."clock_events"."planned_break_minutes" between 1 and 60));--> statement-breakpoint
-- The view carries "e.*" as it was when last recreated: refresh it so it also has break_piece_minutes.
CREATE OR REPLACE VIEW time.v_clock_events AS
  SELECT e.* FROM time.clock_events e
  WHERE NOT EXISTS (SELECT 1 FROM time.clock_event_voids v WHERE v.event_id = e.id);
