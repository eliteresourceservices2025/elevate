-- Applicant pool files: the database also holds the privacy rule for files. A file moves only forward (pending to active or erased;
-- active to archived or erased; archived to erased). Its name changes only when it is erased, and an erased file stays erased and
-- nameless: only the time its stored copy was removed may still be recorded. Replaces the function from 0191 (same trigger).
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
  IF OLD.state = 'erased' THEN
    IF NEW.state IS DISTINCT FROM OLD.state THEN
      RAISE EXCEPTION 'a file cannot go from erased to %', NEW.state;
    END IF;
    IF (NEW.file_name, NEW.mime_type, NEW.size_bytes, NEW.sha256, NEW.uploaded_by, NEW.created_at, NEW.archived_at)
       IS DISTINCT FROM (OLD.file_name, OLD.mime_type, OLD.size_bytes, OLD.sha256, OLD.uploaded_by, OLD.created_at, OLD.archived_at) THEN
      RAISE EXCEPTION 'an erased file cannot change';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
       (OLD.state = 'pending' AND NEW.state IN ('active', 'erased'))
    OR (OLD.state = 'active' AND NEW.state IN ('archived', 'erased'))
    OR (OLD.state = 'archived' AND NEW.state = 'erased')) THEN
    RAISE EXCEPTION 'a file cannot go from % to %', OLD.state, NEW.state;
  END IF;
  IF NEW.file_name IS DISTINCT FROM OLD.file_name AND NEW.state <> 'erased' THEN
    RAISE EXCEPTION 'a file''s name changes only when it is erased';
  END IF;
  RETURN NEW;
END $$;
