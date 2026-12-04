-- Applicant pool: applicants and folders are archived (or erased in place), never deleted; status history is append-only.
CREATE OR REPLACE FUNCTION talent.pool_keep() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'applicant pool records cannot be deleted';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'a record id cannot change';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER pool_applicants_keep BEFORE UPDATE OR DELETE ON talent.pool_applicants FOR EACH ROW EXECUTE FUNCTION talent.pool_keep();--> statement-breakpoint
CREATE TRIGGER pool_folders_keep BEFORE UPDATE OR DELETE ON talent.pool_folders FOR EACH ROW EXECUTE FUNCTION talent.pool_keep();--> statement-breakpoint
CREATE TRIGGER pool_folder_members_keep BEFORE UPDATE OR DELETE ON talent.pool_folder_members FOR EACH ROW EXECUTE FUNCTION talent.pool_keep();--> statement-breakpoint
CREATE TRIGGER pool_applicants_no_truncate BEFORE TRUNCATE ON talent.pool_applicants FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE TRIGGER pool_status_history_append_only BEFORE UPDATE OR DELETE ON talent.pool_status_history FOR EACH ROW EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE TRIGGER pool_status_history_no_truncate BEFORE TRUNCATE ON talent.pool_status_history FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();
