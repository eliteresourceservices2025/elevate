-- Applicant pool files: an active, archived or erased row is never deleted (only an unfinished, pending upload may be), and a row
-- never moves to another person, bucket, path or kind.
CREATE OR REPLACE FUNCTION talent.pool_files_keep() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state = 'pending' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'applicant pool files cannot be deleted';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.applicant_id IS DISTINCT FROM OLD.applicant_id OR NEW.bucket IS DISTINCT FROM OLD.bucket
     OR NEW.path IS DISTINCT FROM OLD.path OR NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'a file''s person, place or kind cannot change';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER pool_files_keep BEFORE UPDATE OR DELETE ON talent.pool_files FOR EACH ROW EXECUTE FUNCTION talent.pool_files_keep();--> statement-breakpoint
CREATE TRIGGER pool_files_no_truncate BEFORE TRUNCATE ON talent.pool_files FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();
