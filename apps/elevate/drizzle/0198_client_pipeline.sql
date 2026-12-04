CREATE TABLE "ops"."client_deal_placements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"history_id" uuid,
	"employee_id" uuid,
	"placed_note_enc" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" uuid,
	CONSTRAINT "client_deal_placements_who_chk" CHECK ("ops"."client_deal_placements"."employee_id" is not null or "ops"."client_deal_placements"."placed_note_enc" is not null)
);
--> statement-breakpoint
ALTER TABLE "ops"."client_deal_placements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."client_deal_status_history" (
	"id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid NOT NULL,
	"status" text NOT NULL,
	"happened_on" date NOT NULL,
	"note_enc" text,
	"recorded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "client_deal_status_history_status_chk" CHECK ("ops"."client_deal_status_history"."status" in ('initial_meeting','contract_sent','waiting_for_contract','contract_signed','interviewing','placed','no_longer_interested'))
);
--> statement-breakpoint
ALTER TABLE "ops"."client_deal_status_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."client_deals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"prospect_id" uuid NOT NULL,
	"role_title" text NOT NULL,
	"role_notes_enc" text,
	"va_halves" smallint NOT NULL,
	"expected_start_date" date,
	"next_follow_up_date" date,
	"follow_up_set_by" uuid,
	"follow_up_notified_for" date,
	"stuck_notified_at" timestamp with time zone,
	"recruiting_opening_id" uuid,
	"status" text NOT NULL,
	"status_on" date NOT NULL,
	"status_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"import_batch_id" uuid,
	"created_by" uuid NOT NULL,
	"updated_by" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "client_deals_status_chk" CHECK ("ops"."client_deals"."status" in ('initial_meeting','contract_sent','waiting_for_contract','contract_signed','interviewing','placed','no_longer_interested')),
	CONSTRAINT "client_deals_va_chk" CHECK ("ops"."client_deals"."va_halves" between 1 and 2000)
);
--> statement-breakpoint
ALTER TABLE "ops"."client_deals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."client_pipeline_import_batches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"file_name" text NOT NULL,
	"source_sha256" text NOT NULL,
	"row_count" integer NOT NULL,
	"flagged_count" integer NOT NULL,
	"payload_enc" text,
	"status" text DEFAULT 'preview' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"discarded_at" timestamp with time zone,
	"applied_at" timestamp with time zone,
	"applied_by" uuid,
	"result" jsonb,
	CONSTRAINT "client_pipeline_import_batches_status_chk" CHECK ("ops"."client_pipeline_import_batches"."status" in ('preview','discarded','applied','undone'))
);
--> statement-breakpoint
ALTER TABLE "ops"."client_pipeline_import_batches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."client_prospects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"business_name" text NOT NULL,
	"contact_name" text,
	"address" text,
	"phone" text,
	"email" text,
	"website" text,
	"industry" text,
	"time_zone" text,
	"notes_enc" text,
	"client_id" uuid,
	"import_batch_id" uuid,
	"created_by" uuid NOT NULL,
	"updated_by" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ops"."client_prospects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ops"."client_deal_placements" ADD CONSTRAINT "client_deal_placements_deal_id_client_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "ops"."client_deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_deal_placements" ADD CONSTRAINT "client_deal_placements_history_id_client_deal_status_history_id_fk" FOREIGN KEY ("history_id") REFERENCES "ops"."client_deal_status_history"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_deal_placements" ADD CONSTRAINT "client_deal_placements_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "core"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_deal_placements" ADD CONSTRAINT "client_deal_placements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_deal_placements" ADD CONSTRAINT "client_deal_placements_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_deal_status_history" ADD CONSTRAINT "client_deal_status_history_deal_id_client_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "ops"."client_deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_deal_status_history" ADD CONSTRAINT "client_deal_status_history_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_deals" ADD CONSTRAINT "client_deals_prospect_id_client_prospects_id_fk" FOREIGN KEY ("prospect_id") REFERENCES "ops"."client_prospects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_deals" ADD CONSTRAINT "client_deals_follow_up_set_by_users_id_fk" FOREIGN KEY ("follow_up_set_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_deals" ADD CONSTRAINT "client_deals_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_deals" ADD CONSTRAINT "client_deals_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_pipeline_import_batches" ADD CONSTRAINT "client_pipeline_import_batches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_pipeline_import_batches" ADD CONSTRAINT "client_pipeline_import_batches_applied_by_users_id_fk" FOREIGN KEY ("applied_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_prospects" ADD CONSTRAINT "client_prospects_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "core"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_prospects" ADD CONSTRAINT "client_prospects_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."client_prospects" ADD CONSTRAINT "client_prospects_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "client_deal_placements_deal_idx" ON "ops"."client_deal_placements" USING btree ("deal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "client_deal_placements_person_idx" ON "ops"."client_deal_placements" USING btree ("deal_id","employee_id") WHERE "ops"."client_deal_placements"."removed_at" is null and "ops"."client_deal_placements"."employee_id" is not null;--> statement-breakpoint
CREATE INDEX "client_deal_status_history_deal_idx" ON "ops"."client_deal_status_history" USING btree ("deal_id","created_at");--> statement-breakpoint
CREATE INDEX "client_deals_prospect_idx" ON "ops"."client_deals" USING btree ("prospect_id");--> statement-breakpoint
CREATE INDEX "client_deals_status_idx" ON "ops"."client_deals" USING btree ("status") WHERE "ops"."client_deals"."archived_at" is null;--> statement-breakpoint
CREATE INDEX "client_deals_follow_up_idx" ON "ops"."client_deals" USING btree ("next_follow_up_date") WHERE "ops"."client_deals"."archived_at" is null;--> statement-breakpoint
CREATE INDEX "client_pipeline_import_batches_created_idx" ON "ops"."client_pipeline_import_batches" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "client_prospects_name_idx" ON "ops"."client_prospects" USING btree (lower("business_name")) WHERE "ops"."client_prospects"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "client_prospects_client_idx" ON "ops"."client_prospects" USING btree ("client_id") WHERE "ops"."client_prospects"."archived_at" is null and "ops"."client_prospects"."client_id" is not null;--> statement-breakpoint
CREATE INDEX "client_prospects_industry_idx" ON "ops"."client_prospects" USING btree ("industry");--> statement-breakpoint
-- Added by hand: the recruiting opening foreign key (this module does not import recruiting's schema) and the protections.
ALTER TABLE "ops"."client_deals" ADD CONSTRAINT "client_deals_recruiting_opening_id_fk" FOREIGN KEY ("recruiting_opening_id") REFERENCES "talent"."job_openings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE OR REPLACE FUNCTION ops.reject_client_pipeline_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME;
END;
$$;--> statement-breakpoint
CREATE TRIGGER client_deal_status_history_append_only BEFORE UPDATE OR DELETE ON ops.client_deal_status_history FOR EACH ROW EXECUTE FUNCTION ops.reject_client_pipeline_change();--> statement-breakpoint
CREATE TRIGGER client_deal_status_history_no_truncate BEFORE TRUNCATE ON ops.client_deal_status_history FOR EACH STATEMENT EXECUTE FUNCTION ops.reject_client_pipeline_change();--> statement-breakpoint
CREATE TRIGGER client_deal_placements_no_delete BEFORE DELETE ON ops.client_deal_placements FOR EACH ROW EXECUTE FUNCTION ops.reject_client_pipeline_change();--> statement-breakpoint
CREATE TRIGGER client_deal_placements_no_truncate BEFORE TRUNCATE ON ops.client_deal_placements FOR EACH STATEMENT EXECUTE FUNCTION ops.reject_client_pipeline_change();--> statement-breakpoint
CREATE TRIGGER client_deals_no_delete BEFORE DELETE ON ops.client_deals FOR EACH ROW EXECUTE FUNCTION ops.reject_client_pipeline_change();--> statement-breakpoint
CREATE TRIGGER client_prospects_no_delete BEFORE DELETE ON ops.client_prospects FOR EACH ROW EXECUTE FUNCTION ops.reject_client_pipeline_change();--> statement-breakpoint
-- A placement only ever gets removed (once): nothing else on it changes.
CREATE OR REPLACE FUNCTION ops.client_deal_placement_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.removed_at IS NOT NULL
     OR NEW.removed_at IS NULL
     OR NEW.removed_by IS NULL
     OR (NEW.id, NEW.deal_id, NEW.history_id, NEW.employee_id, NEW.placed_note_enc, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM (OLD.id, OLD.deal_id, OLD.history_id, OLD.employee_id, OLD.placed_note_enc, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'ops.client_deal_placements: a placement can only be removed';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER client_deal_placements_guard BEFORE UPDATE ON ops.client_deal_placements FOR EACH ROW EXECUTE FUNCTION ops.client_deal_placement_guard();--> statement-breakpoint
-- A deal's status is the newest history row: copied here by the trigger below, never written directly.
CREATE OR REPLACE FUNCTION ops.client_deal_status_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF pg_trigger_depth() = 1 AND (NEW.status, NEW.status_on, NEW.status_at) IS DISTINCT FROM (OLD.status, OLD.status_on, OLD.status_at) THEN
    RAISE EXCEPTION 'ops.client_deals: the status changes only through ops.client_deal_status_history';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER client_deals_status_guard BEFORE UPDATE ON ops.client_deals FOR EACH ROW EXECUTE FUNCTION ops.client_deal_status_guard();--> statement-breakpoint
CREATE OR REPLACE FUNCTION ops.client_deal_status_copy() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE ops.client_deals
     SET status = NEW.status, status_on = NEW.happened_on, status_at = NEW.created_at, stuck_notified_at = NULL, updated_at = clock_timestamp()
   WHERE id = NEW.deal_id;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER client_deal_status_history_copy AFTER INSERT ON ops.client_deal_status_history FOR EACH ROW EXECUTE FUNCTION ops.client_deal_status_copy();
