-- Applicant pool interviews (phase 3). An event is never deleted and never moves to another person or kind; its outcome history
-- and the follow-ups are append-only, except that their free text may be blanked once the person is erased (privacy request),
-- the same exception migration 0189 made for status history notes.
CREATE OR REPLACE FUNCTION talent.pool_event_keep() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'applicant pool interviews cannot be deleted';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.applicant_id IS DISTINCT FROM OLD.applicant_id OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'an interview''s person, kind and creation cannot change';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER pool_events_keep BEFORE UPDATE OR DELETE ON talent.pool_events FOR EACH ROW EXECUTE FUNCTION talent.pool_event_keep();--> statement-breakpoint
CREATE TRIGGER pool_events_no_truncate BEFORE TRUNCATE ON talent.pool_events FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
-- TG_ARGV[0] names the one text column an erase may blank.
CREATE OR REPLACE FUNCTION talent.pool_text_redact_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) ->> TG_ARGV[0]) IS NULL
     AND (to_jsonb(NEW) - TG_ARGV[0]) = (to_jsonb(OLD) - TG_ARGV[0])
     AND EXISTS (SELECT 1 FROM talent.pool_applicants a WHERE a.id = OLD.applicant_id AND a.anonymized_at IS NOT NULL) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '%.% is append-only', TG_TABLE_SCHEMA, TG_TABLE_NAME;
END $$;--> statement-breakpoint
CREATE TRIGGER pool_event_history_append_only BEFORE UPDATE OR DELETE ON talent.pool_event_history FOR EACH ROW EXECUTE FUNCTION talent.pool_text_redact_guard('remark');--> statement-breakpoint
CREATE TRIGGER pool_event_history_no_truncate BEFORE TRUNCATE ON talent.pool_event_history FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE TRIGGER pool_follow_ups_append_only BEFORE UPDATE OR DELETE ON talent.pool_follow_ups FOR EACH ROW EXECUTE FUNCTION talent.pool_text_redact_guard('note');--> statement-breakpoint
CREATE TRIGGER pool_follow_ups_no_truncate BEFORE TRUNCATE ON talent.pool_follow_ups FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();
