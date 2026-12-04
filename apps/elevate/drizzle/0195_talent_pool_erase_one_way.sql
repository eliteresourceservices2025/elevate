-- An erase (privacy request) is one-way: once anonymized_at is set it never changes. The history, interview and follow-up guards only
-- let free text be blanked for an erased person, so clearing anonymized_at again must be impossible.
CREATE OR REPLACE FUNCTION talent.pool_erase_one_way() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.anonymized_at IS NOT NULL AND NEW.anonymized_at IS DISTINCT FROM OLD.anonymized_at THEN
    RAISE EXCEPTION 'an erase cannot be undone';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER pool_applicants_erase_one_way BEFORE UPDATE ON talent.pool_applicants FOR EACH ROW EXECUTE FUNCTION talent.pool_erase_one_way();
