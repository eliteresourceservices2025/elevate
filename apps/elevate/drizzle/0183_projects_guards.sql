-- Boards: nothing is deleted (boards, columns and cards are archived), history is append-only, a removed mark is set once and stays.
-- Ranks compare byte by byte, so the database orders cards exactly as the app does.
ALTER TABLE ops.board_columns ALTER COLUMN rank TYPE text COLLATE "C";--> statement-breakpoint
ALTER TABLE ops.cards ALTER COLUMN rank TYPE text COLLATE "C";--> statement-breakpoint
ALTER TABLE ops.card_checklist_items ALTER COLUMN rank TYPE text COLLATE "C";--> statement-breakpoint
CREATE OR REPLACE FUNCTION ops.projects_keep() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'boards, columns, labels and cards cannot be deleted';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'a record id cannot change';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION ops.cards_keep() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cards cannot be deleted';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.board_id IS DISTINCT FROM OLD.board_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a card cannot move to another board or be rewritten as someone else''s';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER boards_keep BEFORE UPDATE OR DELETE ON ops.boards FOR EACH ROW EXECUTE FUNCTION ops.projects_keep();--> statement-breakpoint
CREATE TRIGGER board_columns_keep BEFORE UPDATE OR DELETE ON ops.board_columns FOR EACH ROW EXECUTE FUNCTION ops.projects_keep();--> statement-breakpoint
CREATE TRIGGER board_labels_keep BEFORE UPDATE OR DELETE ON ops.board_labels FOR EACH ROW EXECUTE FUNCTION ops.projects_keep();--> statement-breakpoint
CREATE TRIGGER cards_keep BEFORE UPDATE OR DELETE ON ops.cards FOR EACH ROW EXECUTE FUNCTION ops.cards_keep();--> statement-breakpoint
CREATE TRIGGER boards_no_truncate BEFORE TRUNCATE ON ops.boards FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE TRIGGER cards_no_truncate BEFORE TRUNCATE ON ops.cards FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE OR REPLACE FUNCTION ops.card_comments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'comments cannot be deleted';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.card_id IS DISTINCT FROM OLD.card_id
     OR NEW.author_user_id IS DISTINCT FROM OLD.author_user_id
     OR NEW.body_enc IS DISTINCT FROM OLD.body_enc
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (OLD.removed_at IS NOT NULL AND NEW.removed_at IS DISTINCT FROM OLD.removed_at) THEN
    RAISE EXCEPTION 'a comment cannot be rewritten';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER card_comments_guard BEFORE UPDATE OR DELETE ON ops.card_comments FOR EACH ROW EXECUTE FUNCTION ops.card_comments_guard();--> statement-breakpoint
CREATE TRIGGER card_comments_no_truncate BEFORE TRUNCATE ON ops.card_comments FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE TRIGGER card_comment_revisions_append_only BEFORE UPDATE OR DELETE ON ops.card_comment_revisions FOR EACH ROW EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE TRIGGER card_comment_revisions_no_truncate BEFORE TRUNCATE ON ops.card_comment_revisions FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE TRIGGER card_events_append_only BEFORE UPDATE OR DELETE ON ops.card_events FOR EACH ROW EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE TRIGGER card_events_no_truncate BEFORE TRUNCATE ON ops.card_events FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE OR REPLACE FUNCTION ops.card_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'checklist items are marked removed, not deleted';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.card_id IS DISTINCT FROM OLD.card_id
     OR NEW.text_enc IS DISTINCT FROM OLD.text_enc
     OR (OLD.removed_at IS NOT NULL AND NEW.removed_at IS DISTINCT FROM OLD.removed_at) THEN
    RAISE EXCEPTION 'a checklist item cannot be rewritten';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER card_checklist_items_guard BEFORE UPDATE OR DELETE ON ops.card_checklist_items FOR EACH ROW EXECUTE FUNCTION ops.card_items_guard();--> statement-breakpoint
-- A file row can be deleted only while its upload is unfinished (no sha256): the daily clean-up does that.
CREATE OR REPLACE FUNCTION ops.card_files_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.sha256 IS NOT NULL THEN
      RAISE EXCEPTION 'a card file is marked removed, not deleted';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.card_id IS DISTINCT FROM OLD.card_id
     OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
     OR NEW.storage_path IS DISTINCT FROM OLD.storage_path
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (OLD.sha256 IS NOT NULL AND (NEW.sha256 IS DISTINCT FROM OLD.sha256 OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes OR NEW.mime IS DISTINCT FROM OLD.mime OR NEW.file_name IS DISTINCT FROM OLD.file_name))
     OR (OLD.removed_at IS NOT NULL AND NEW.removed_at IS DISTINCT FROM OLD.removed_at) THEN
    RAISE EXCEPTION 'a card file cannot be rewritten';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER card_files_guard BEFORE UPDATE OR DELETE ON ops.card_files FOR EACH ROW EXECUTE FUNCTION ops.card_files_guard();
