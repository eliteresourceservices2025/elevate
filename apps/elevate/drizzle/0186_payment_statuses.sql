CREATE TABLE "payroll"."pay_payment_statuses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payment_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"status" text NOT NULL,
	"reason_enc" text,
	"set_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_payment_statuses_status_chk" CHECK ("payroll"."pay_payment_statuses"."status" in ('pending','cleared','failed')),
	CONSTRAINT "pay_payment_statuses_reason_chk" CHECK ("payroll"."pay_payment_statuses"."reason_enc" is null or "payroll"."pay_payment_statuses"."status" = 'failed')
);
--> statement-breakpoint
ALTER TABLE "payroll"."pay_payment_statuses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payroll"."pay_payment_statuses" ADD CONSTRAINT "pay_payment_statuses_payment_id_pay_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "payroll"."pay_payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll"."pay_payment_statuses" ADD CONSTRAINT "pay_payment_statuses_run_id_pay_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "payroll"."pay_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll"."pay_payment_statuses" ADD CONSTRAINT "pay_payment_statuses_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "core"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll"."pay_payment_statuses" ADD CONSTRAINT "pay_payment_statuses_set_by_users_id_fk" FOREIGN KEY ("set_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pay_payment_statuses_payment_idx" ON "payroll"."pay_payment_statuses" USING btree ("payment_id","created_at");--> statement-breakpoint
CREATE INDEX "pay_payment_statuses_run_idx" ON "payroll"."pay_payment_statuses" USING btree ("run_id");--> statement-breakpoint
-- Added by hand. Bank status of a payment (owner decision 2026-12-03): append-only like every payroll record; a DELETE passes only
-- inside payroll.purge_archived_test_data() (payroll.reject_change() checks the purge flag).
CREATE TRIGGER pay_payment_statuses_append_only BEFORE UPDATE OR DELETE ON payroll.pay_payment_statuses FOR EACH ROW EXECUTE FUNCTION payroll.reject_change();
--> statement-breakpoint
CREATE TRIGGER pay_payment_statuses_no_truncate BEFORE TRUNCATE ON payroll.pay_payment_statuses FOR EACH STATEMENT EXECUTE FUNCTION payroll.reject_change();
--> statement-breakpoint
-- A status row names the same run and person as its payment, so it can't be filed against someone else.
CREATE OR REPLACE FUNCTION payroll.pay_payment_status_matches() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM payroll.pay_payments p WHERE p.id = NEW.payment_id AND p.run_id = NEW.run_id AND p.employee_id = NEW.employee_id
  ) THEN
    RAISE EXCEPTION 'A payment status must name the run and person of its payment';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER pay_payment_statuses_match BEFORE INSERT ON payroll.pay_payment_statuses FOR EACH ROW EXECUTE FUNCTION payroll.pay_payment_status_matches();
--> statement-breakpoint
-- The delete-for-good function from 0137, unchanged except that it also removes the bank status rows (before the payments they point to).
CREATE OR REPLACE FUNCTION payroll.purge_archived_test_data(
  p_runs boolean,
  p_invoices boolean,
  p_retired boolean DEFAULT false,
  p_only_runs uuid[] DEFAULT NULL,
  p_only_invoices uuid[] DEFAULT NULL
)
RETURNS TABLE (runs_deleted integer, invoices_deleted integer, runs_kept integer, invoices_kept integer, deleted_run_ids uuid[], deleted_invoice_ids uuid[])
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  run_ids uuid[] := '{}';
  inv_ids uuid[] := '{}';
  blocked uuid[] := '{}';
  all_runs uuid[] := '{}';
  all_invs uuid[] := '{}';
  prev_runs integer;
  prev_blocked integer;
  new_blocked uuid[];
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('pay_runs'));
  PERFORM pg_advisory_xact_lock(hashtext('invoices.number'));

  IF p_runs THEN
    SELECT coalesce(array_agg(r.id), '{}') INTO all_runs
      FROM payroll.pay_runs r
      WHERE r.archived_at IS NOT NULL AND (r.is_test OR r.status = 'cancelled') AND (p_only_runs IS NULL OR r.id = ANY (p_only_runs));
  END IF;
  SELECT coalesce(array_agg(i.id), '{}') INTO all_invs
    FROM ops.invoices i
    WHERE ((p_invoices AND i.is_test AND ops.invoice_last_kind(i.id) = 'archived') OR (p_retired AND ops.invoice_last_kind(i.id) IN ('voided', 'superseded')))
      AND (p_only_invoices IS NULL OR i.id = ANY (p_only_invoices));
  run_ids := all_runs;

  LOOP
    prev_runs := cardinality(run_ids);
    prev_blocked := cardinality(blocked);
    SELECT coalesce(array_agg(i.id), '{}') INTO inv_ids
      FROM ops.invoices i
      WHERE NOT (i.id = ANY (blocked)) AND (
        (p_invoices AND i.is_test AND ops.invoice_last_kind(i.id) = 'archived' AND (p_only_invoices IS NULL OR i.id = ANY (p_only_invoices)))
        OR (p_retired AND ops.invoice_last_kind(i.id) IN ('voided', 'superseded') AND (p_only_invoices IS NULL OR i.id = ANY (p_only_invoices)))
        OR (i.is_test AND i.run_id = ANY (run_ids) AND ops.invoice_last_kind(i.id) IN ('archived', 'superseded'))
      );
    -- A run stays when any invoice on it is not going.
    SELECT coalesce(array_agg(r), '{}') INTO run_ids FROM unnest(run_ids) AS r
      WHERE NOT EXISTS (SELECT 1 FROM ops.invoices i WHERE i.run_id = r AND NOT (i.id = ANY (inv_ids)));
    -- An invoice stays when an invoice that stays points to it as its replacement.
    SELECT coalesce(array_agg(DISTINCT e.replaced_by), '{}') INTO new_blocked
      FROM ops.invoice_events e
      WHERE e.replaced_by = ANY (inv_ids) AND NOT (e.invoice_id = ANY (inv_ids));
    blocked := blocked || new_blocked;
    EXIT WHEN cardinality(run_ids) = prev_runs AND cardinality(new_blocked) = 0;
    EXIT WHEN cardinality(run_ids) = prev_runs AND cardinality(blocked) = prev_blocked;
  END LOOP;

  -- A deleted REAL invoice leaves its number behind: the next one starts above it, so a number is never used twice.
  INSERT INTO ops.invoice_number_floor (year, is_test, seq)
    SELECT i.year, i.is_test, max(i.seq) FROM ops.invoices i WHERE i.id = ANY (inv_ids) AND NOT i.is_test GROUP BY i.year, i.is_test
    ON CONFLICT (year, is_test) DO UPDATE SET seq = greatest(ops.invoice_number_floor.seq, EXCLUDED.seq);

  PERFORM set_config('payroll.purge', 'on', true);

  DELETE FROM ops.invoice_events WHERE invoice_id = ANY (inv_ids);
  DELETE FROM ops.invoices WHERE id = ANY (inv_ids);
  DELETE FROM payroll.timesheet_imports WHERE run_id = ANY (run_ids);
  DELETE FROM payroll.pay_run_releases WHERE run_id = ANY (run_ids);
  DELETE FROM payroll.pay_run_signatures WHERE run_id = ANY (run_ids);
  DELETE FROM payroll.pay_change_log WHERE run_id = ANY (run_ids);
  DELETE FROM payroll.pay_payment_statuses WHERE run_id = ANY (run_ids);
  DELETE FROM payroll.pay_payments WHERE run_id = ANY (run_ids);
  DELETE FROM payroll.pay_approvals WHERE run_id = ANY (run_ids);
  DELETE FROM payroll.pay_run_items WHERE run_id = ANY (run_ids);
  DELETE FROM payroll.pay_run_lines WHERE run_id = ANY (run_ids);
  DELETE FROM payroll.pay_runs WHERE id = ANY (run_ids);

  PERFORM set_config('payroll.purge', 'off', true);

  runs_deleted := cardinality(run_ids);
  invoices_deleted := cardinality(inv_ids);
  runs_kept := cardinality(all_runs) - cardinality(run_ids);
  invoices_kept := (SELECT count(*)::integer FROM unnest(all_invs) AS a WHERE NOT (a = ANY (inv_ids)));
  deleted_run_ids := run_ids;
  deleted_invoice_ids := inv_ids;
  RETURN NEXT;
END;
$$;
