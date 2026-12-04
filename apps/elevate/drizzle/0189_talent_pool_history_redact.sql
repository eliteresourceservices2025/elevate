-- Applicant pool status history stays append-only, with one exception: when a person is erased (privacy request), their
-- history notes may be blanked. Nothing else in a history row can ever change, and rows can never be deleted.
CREATE OR REPLACE FUNCTION talent.pool_history_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.note IS NULL
     AND (to_jsonb(NEW) - 'note') = (to_jsonb(OLD) - 'note')
     AND EXISTS (SELECT 1 FROM talent.pool_applicants a WHERE a.id = OLD.applicant_id AND a.anonymized_at IS NOT NULL) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'talent.pool_status_history is append-only';
END $$;--> statement-breakpoint
DROP TRIGGER pool_status_history_append_only ON talent.pool_status_history;--> statement-breakpoint
CREATE TRIGGER pool_status_history_append_only BEFORE UPDATE OR DELETE ON talent.pool_status_history FOR EACH ROW EXECUTE FUNCTION talent.pool_history_guard();
