-- Applicant pool client links (phase 4). A link is never deleted (HR turns it off or it expires); a person's place on a link keeps
-- who, which files and when, and only its order and removal can change (a removal is final). Client answers are append-only,
-- except that their note and typed name may both be blanked once the person is erased (privacy request).
CREATE OR REPLACE FUNCTION talent.pool_share_keep() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'client links cannot be deleted';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a client link''s maker and creation cannot change';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'a turned-off client link stays off';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER pool_shares_keep BEFORE UPDATE OR DELETE ON talent.pool_shares FOR EACH ROW EXECUTE FUNCTION talent.pool_share_keep();--> statement-breakpoint
CREATE TRIGGER pool_shares_no_truncate BEFORE TRUNCATE ON talent.pool_shares FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE OR REPLACE FUNCTION talent.pool_share_item_keep() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'people on a client link cannot be deleted';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.share_id IS DISTINCT FROM OLD.share_id OR NEW.applicant_id IS DISTINCT FROM OLD.applicant_id
     OR NEW.resume_file_id IS DISTINCT FROM OLD.resume_file_id OR NEW.video_file_id IS DISTINCT FROM OLD.video_file_id
     OR NEW.added_by IS DISTINCT FROM OLD.added_by OR NEW.added_at IS DISTINCT FROM OLD.added_at THEN
    RAISE EXCEPTION 'only the order and removal of a person on a client link can change';
  END IF;
  IF OLD.removed_at IS NOT NULL AND NEW.removed_at IS DISTINCT FROM OLD.removed_at THEN
    RAISE EXCEPTION 'a removal from a client link is final';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER pool_share_items_keep BEFORE UPDATE OR DELETE ON talent.pool_share_items FOR EACH ROW EXECUTE FUNCTION talent.pool_share_item_keep();--> statement-breakpoint
CREATE TRIGGER pool_share_items_no_truncate BEFORE TRUNCATE ON talent.pool_share_items FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
-- Like pool_text_redact_guard (0194), for any number of text columns named in TG_ARGV: an update may only blank them, all else
-- unchanged, and only for an erased person.
CREATE OR REPLACE FUNCTION talent.pool_texts_redact_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  n jsonb;
  o jsonb;
  i integer;
BEGIN
  IF TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM talent.pool_applicants a WHERE a.id = OLD.applicant_id AND a.anonymized_at IS NOT NULL) THEN
    n := to_jsonb(NEW);
    o := to_jsonb(OLD);
    FOR i IN 0 .. TG_NARGS - 1 LOOP
      IF (n ->> TG_ARGV[i]) IS NOT NULL THEN
        RAISE EXCEPTION '%.% is append-only', TG_TABLE_SCHEMA, TG_TABLE_NAME;
      END IF;
      n := n - TG_ARGV[i];
      o := o - TG_ARGV[i];
    END LOOP;
    IF n = o THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION '%.% is append-only', TG_TABLE_SCHEMA, TG_TABLE_NAME;
END $$;--> statement-breakpoint
CREATE TRIGGER pool_share_responses_append_only BEFORE UPDATE OR DELETE ON talent.pool_share_responses FOR EACH ROW EXECUTE FUNCTION talent.pool_texts_redact_guard('note', 'responder_name');--> statement-breakpoint
CREATE TRIGGER pool_share_responses_no_truncate BEFORE TRUNCATE ON talent.pool_share_responses FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();
