-- What the person sent never changes and nothing is deleted. Only triage fields move (priority, category, route, status, assignee,
-- links, times). Messages and history are append-only.
CREATE OR REPLACE FUNCTION ops.support_tickets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'support tickets cannot be deleted';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.requester_user_id IS DISTINCT FROM OLD.requester_user_id
     OR NEW.subject_enc IS DISTINCT FROM OLD.subject_enc
     OR NEW.body_enc IS DISTINCT FROM OLD.body_enc
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a support ticket cannot be rewritten';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER support_tickets_guard BEFORE UPDATE OR DELETE ON ops.support_tickets FOR EACH ROW EXECUTE FUNCTION ops.support_tickets_guard();--> statement-breakpoint
CREATE TRIGGER support_tickets_no_truncate BEFORE TRUNCATE ON ops.support_tickets FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE TRIGGER support_ticket_messages_append_only BEFORE UPDATE OR DELETE ON ops.support_ticket_messages FOR EACH ROW EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE TRIGGER support_ticket_messages_no_truncate BEFORE TRUNCATE ON ops.support_ticket_messages FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE TRIGGER support_ticket_events_append_only BEFORE UPDATE OR DELETE ON ops.support_ticket_events FOR EACH ROW EXECUTE FUNCTION talent.reject_change();--> statement-breakpoint
CREATE TRIGGER support_ticket_events_no_truncate BEFORE TRUNCATE ON ops.support_ticket_events FOR EACH STATEMENT EXECUTE FUNCTION talent.reject_change();
