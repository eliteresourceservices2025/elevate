import { sql } from "drizzle-orm";
import { check, date, index, integer, jsonb, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { ops } from "@/modules/audit/schema";
import { users } from "@/modules/core/schema";
import { clients, employees } from "@/modules/people/schema";

// Client pipeline (owner request 2026-12-04): prospective and current clients and the status of each VA-staffing deal. Executive,
// HR Admin and Super Admin only. Prospects are NOT core.clients (that table feeds the schedule and clock pickers); a prospect links to
// its real client once there is one. Ids are made in the app so the encryption contexts can carry them ("<table>:<field>:<id>").
// Notes are encrypted; contact details are plain business contacts. Nothing is deleted: rows are archived.
// Hand-written in the migration: the recruiting opening foreign key (this module never imports recruiting's schema) and the triggers
// (status history and placements append-only; a deal's status changes only through a history row).

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`);
const STATUS_CHECK = sql.raw(`('initial_meeting','contract_sent','waiting_for_contract','contract_signed','interviewing','placed','no_longer_interested')`);

/** One business: the prospect or client the executives talk to. */
export const clientProspects = ops
  .table(
    "client_prospects",
    {
      id: uuid("id").primaryKey(),
      businessName: text("business_name").notNull(),
      contactName: text("contact_name"),
      address: text("address"),
      phone: text("phone"),
      email: text("email"),
      website: text("website"),
      industry: text("industry"),
      /** IANA zone of the client (schedules show it once they become a real client). */
      timeZone: text("time_zone"),
      /** How many VAs the client needs in all, typed by the executives (halves: 1 = 0.5 VA). Separate from each deal's own count. */
      vasNeededHalves: smallint("vas_needed_halves"),
      notesEnc: text("notes_enc"),
      /** The real client in People > Clients, once linked or created at Placed. */
      clientId: uuid("client_id").references(() => clients.id),
      importBatchId: uuid("import_batch_id"),
      createdBy: uuid("created_by")
        .notNull()
        .references(() => users.id),
      updatedBy: uuid("updated_by").references(() => users.id),
      archivedAt: timestamp("archived_at", { withTimezone: true }),
      createdAt: createdAt(),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    },
    (t) => [
      uniqueIndex("client_prospects_name_idx").on(sql`lower(${t.businessName})`).where(sql`${t.archivedAt} is null`),
      uniqueIndex("client_prospects_client_idx").on(t.clientId).where(sql`${t.archivedAt} is null and ${t.clientId} is not null`),
      index("client_prospects_industry_idx").on(t.industry),
      check("client_prospects_vas_needed_chk", sql`${t.vasNeededHalves} is null or ${t.vasNeededHalves} between 1 and 2000`),
    ],
  )
  .enableRLS();

/** One request of a prospect (an "opening" in the sheet): a role, how many VAs, and where it stands now. */
export const clientDeals = ops
  .table(
    "client_deals",
    {
      id: uuid("id").primaryKey(),
      prospectId: uuid("prospect_id")
        .notNull()
        .references(() => clientProspects.id),
      roleTitle: text("role_title").notNull(),
      roleNotesEnc: text("role_notes_enc"),
      /** How many VAs, in halves (1 = half a VA, 2 = one VA): the sheet has part-time "0.5" requests. */
      vaHalves: smallint("va_halves").notNull(),
      expectedStartDate: date("expected_start_date"),
      nextFollowUpDate: date("next_follow_up_date"),
      /** Who set the follow-up date: the reminder goes to them. */
      followUpSetBy: uuid("follow_up_set_by").references(() => users.id),
      /** The follow-up date a reminder was already sent for (once per date). */
      followUpNotifiedFor: date("follow_up_notified_for"),
      /** When the "waiting too long" reminder was sent; cleared by every status change. */
      stuckNotifiedAt: timestamp("stuck_notified_at", { withTimezone: true }),
      recruitingOpeningId: uuid("recruiting_opening_id"),
      /** The newest status row, copied here by a trigger (never written directly). */
      status: text("status").notNull(),
      statusOn: date("status_on").notNull(),
      statusAt: timestamp("status_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
      importBatchId: uuid("import_batch_id"),
      createdBy: uuid("created_by")
        .notNull()
        .references(() => users.id),
      updatedBy: uuid("updated_by").references(() => users.id),
      archivedAt: timestamp("archived_at", { withTimezone: true }),
      createdAt: createdAt(),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    },
    (t) => [
      index("client_deals_prospect_idx").on(t.prospectId),
      index("client_deals_status_idx").on(t.status).where(sql`${t.archivedAt} is null`),
      index("client_deals_follow_up_idx").on(t.nextFollowUpDate).where(sql`${t.archivedAt} is null`),
      check("client_deals_status_chk", sql`${t.status} in ${STATUS_CHECK}`),
      check("client_deals_va_chk", sql`${t.vaHalves} between 1 and 2000`),
    ],
  )
  .enableRLS();

/** Every status a deal has had, with the day it happened. Append-only (trigger). */
export const clientDealStatusHistory = ops
  .table(
    "client_deal_status_history",
    {
      id: uuid("id").primaryKey(),
      dealId: uuid("deal_id")
        .notNull()
        .references(() => clientDeals.id),
      status: text("status").notNull(),
      happenedOn: date("happened_on").notNull(),
      noteEnc: text("note_enc"),
      recordedBy: uuid("recorded_by")
        .notNull()
        .references(() => users.id),
      createdAt: createdAt(),
    },
    (t) => [index("client_deal_status_history_deal_idx").on(t.dealId, t.createdAt), check("client_deal_status_history_status_chk", sql`${t.status} in ${STATUS_CHECK}`)],
  )
  .enableRLS();

/** The VAs placed on a deal: a person from People, or (from the sheet import) a name kept as an encrypted note until HR links someone. */
export const clientDealPlacements = ops
  .table(
    "client_deal_placements",
    {
      id: uuid("id").primaryKey(),
      dealId: uuid("deal_id")
        .notNull()
        .references(() => clientDeals.id),
      historyId: uuid("history_id").references(() => clientDealStatusHistory.id),
      employeeId: uuid("employee_id").references(() => employees.id),
      placedNoteEnc: text("placed_note_enc"),
      createdBy: uuid("created_by")
        .notNull()
        .references(() => users.id),
      createdAt: createdAt(),
      removedAt: timestamp("removed_at", { withTimezone: true }),
      removedBy: uuid("removed_by").references(() => users.id),
    },
    (t) => [
      index("client_deal_placements_deal_idx").on(t.dealId),
      uniqueIndex("client_deal_placements_person_idx").on(t.dealId, t.employeeId).where(sql`${t.removedAt} is null and ${t.employeeId} is not null`),
      check("client_deal_placements_who_chk", sql`${t.employeeId} is not null or ${t.placedNoteEnc} is not null`),
    ],
  )
  .enableRLS();

/** A staged spreadsheet upload: one encrypted payload of rows, wiped on apply, on discard and after 14 days. Counts stay. */
export const clientPipelineImportBatches = ops
  .table(
    "client_pipeline_import_batches",
    {
      id: uuid("id").primaryKey(),
      fileName: text("file_name").notNull(),
      sourceSha256: text("source_sha256").notNull(),
      rowCount: integer("row_count").notNull(),
      flaggedCount: integer("flagged_count").notNull(),
      payloadEnc: text("payload_enc"),
      status: text("status").notNull().default("preview"),
      createdBy: uuid("created_by")
        .notNull()
        .references(() => users.id),
      createdAt: createdAt(),
      discardedAt: timestamp("discarded_at", { withTimezone: true }),
      appliedAt: timestamp("applied_at", { withTimezone: true }),
      appliedBy: uuid("applied_by").references(() => users.id),
      result: jsonb("result").$type<Record<string, number>>(),
    },
    (t) => [index("client_pipeline_import_batches_created_idx").on(t.createdAt), check("client_pipeline_import_batches_status_chk", sql`${t.status} in ('preview','discarded','applied','undone')`)],
  )
  .enableRLS();
