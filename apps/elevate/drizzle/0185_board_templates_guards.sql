-- Board templates are archived, never deleted, and what one holds is written once.
CREATE OR REPLACE FUNCTION ops.board_templates_keep() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'board templates cannot be deleted';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.content_enc IS DISTINCT FROM OLD.content_enc
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a board template cannot be rewritten';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER board_templates_keep BEFORE UPDATE OR DELETE ON ops.board_templates FOR EACH ROW EXECUTE FUNCTION ops.board_templates_keep();--> statement-breakpoint
CREATE TRIGGER board_templates_no_truncate BEFORE TRUNCATE ON ops.board_templates FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();
