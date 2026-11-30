import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { clockCorrections } from "@/modules/attendance/schema";
import { ops } from "@/modules/audit/schema";
import { users } from "@/modules/core/schema";
import { employees } from "@/modules/people/schema";

/**
 * A request for help (technical support). Staff-written text: never client or patient information (the form says so). HR and Super Admin
 * read and close them; the person sees their own. The same request is also emailed to the support address.
 */
export const supportRequests = ops
  .table(
    "support_requests",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id),
      /** The sign-in email at the time, so a reply still has an address if the account changes. */
      email: text("email").notNull(),
      topic: text("topic").notNull(),
      subject: text("subject").notNull(),
      message: text("message").notNull(),
      /** The page the person was on (a relative path), if they chose to share it. */
      page: text("page"),
      status: text("status").notNull().default("open"),
      /** Whether the email to the support address went out (no email service = false: HR still has it here). */
      emailed: boolean("emailed").notNull().default(false),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      closedAt: timestamp("closed_at", { withTimezone: true }),
      closedBy: uuid("closed_by").references(() => users.id),
    },
    (t) => [
      index("support_requests_status_idx").on(t.status, t.createdAt),
      index("support_requests_user_idx").on(t.userId, t.createdAt),
      check("support_requests_status_chk", sql`${t.status} in ('open','closed')`),
      check("support_requests_topic_chk", sql`${t.topic} in ('sign_in','time_clock','jibble','data','other')`),
    ],
  )
  .enableRLS();

/**
 * A Support desk ticket (owner decision 2026-11-27: one desk replaces Contact support and the technical issue reports). Subject and
 * description are encrypted (`support_ticket:<id>:subject|body`). What the person sent never changes and nothing is deleted (triggers).
 * Written by the person: never client or patient information.
 */
export const supportTickets = ops
  .table(
    "support_tickets",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      /** The number people quote: HD-1001. */
      number: integer("number").notNull().generatedAlwaysAsIdentity({ startWith: 1001 }),
      requesterUserId: uuid("requester_user_id")
        .notNull()
        .references(() => users.id),
      /** The requester's people record, when they have one: lead routing needs it. */
      employeeId: uuid("employee_id").references(() => employees.id),
      category: text("category").notNull(),
      route: text("route").notNull(),
      priority: text("priority").notNull().default("normal"),
      status: text("status").notNull().default("new"),
      subjectEnc: text("subject_enc").notNull(),
      bodyEnc: text("body_enc").notNull(),
      /** The day affected, in the person's own zone (hours and outages). */
      workDate: date("work_date", { mode: "string" }),
      assigneeUserId: uuid("assignee_user_id").references(() => users.id),
      /** A time correction this ticket is about. The ticket never changes hours; the correction does. */
      correctionId: uuid("correction_id").references(() => clockCorrections.id),
      firstReplyDueAt: timestamp("first_reply_due_at", { withTimezone: true }).notNull(),
      firstRepliedAt: timestamp("first_replied_at", { withTimezone: true }),
      overdueNotifiedAt: timestamp("overdue_notified_at", { withTimezone: true }),
      resolvedAt: timestamp("resolved_at", { withTimezone: true }),
      closedAt: timestamp("closed_at", { withTimezone: true }),
      /** Set on items carried over from the old inboxes, so a second run copies nothing twice. */
      legacyType: text("legacy_type"),
      legacyId: uuid("legacy_id"),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      uniqueIndex("support_tickets_number_idx").on(t.number),
      uniqueIndex("support_tickets_legacy_idx").on(t.legacyType, t.legacyId),
      index("support_tickets_requester_idx").on(t.requesterUserId, t.createdAt),
      index("support_tickets_status_idx").on(t.status, t.firstReplyDueAt),
      index("support_tickets_assignee_idx").on(t.assigneeUserId, t.status),
      check("support_tickets_category_chk", sql`${t.category} in ('hours','tracker_app','device','internet_power','sign_in','other')`),
      check("support_tickets_route_chk", sql`${t.route} in ('lead','desk')`),
      check("support_tickets_priority_chk", sql`${t.priority} in ('low','normal','high','urgent')`),
      check("support_tickets_status_chk", sql`${t.status} in ('new','open','waiting_on_requester','resolved','closed')`),
      check("support_tickets_resolved_chk", sql`(${t.resolvedAt} is not null) = (${t.status} in ('resolved','closed'))`),
      check("support_tickets_closed_chk", sql`(${t.closedAt} is not null) = (${t.status} = 'closed')`),
    ],
  )
  .enableRLS();

/** Replies and handler-only notes. Append-only; encrypted (`support_ticket_message:<ticketId>:<messageId>`). */
export const supportTicketMessages = ops
  .table(
    "support_ticket_messages",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      ticketId: uuid("ticket_id")
        .notNull()
        .references(() => supportTickets.id),
      authorUserId: uuid("author_user_id")
        .notNull()
        .references(() => users.id),
      /** An internal note is never shown to the requester. */
      kind: text("kind").notNull().default("reply"),
      bodyEnc: text("body_enc").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [index("support_ticket_messages_idx").on(t.ticketId, t.createdAt), check("support_ticket_messages_kind_chk", sql`${t.kind} in ('reply','internal_note')`)],
  )
  .enableRLS();

/** What happened to a ticket, when and by whom (null actor: a job). Append-only; values are slugs and ids, never text. */
export const supportTicketEvents = ops
  .table(
    "support_ticket_events",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      ticketId: uuid("ticket_id")
        .notNull()
        .references(() => supportTickets.id),
      actorUserId: uuid("actor_user_id").references(() => users.id),
      kind: text("kind").notNull(),
      fromValue: text("from_value"),
      toValue: text("to_value"),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [index("support_ticket_events_idx").on(t.ticketId, t.createdAt), check("support_ticket_events_kind_chk", sql`${t.kind} in ('created','status','priority','category','assignee','correction')`)],
  )
  .enableRLS();

/** Screenshots on a ticket. The file is deleted 90 days after the ticket closes; the row stays. */
export const supportTicketFiles = ops
  .table(
    "support_ticket_files",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      /** Null until the ticket is sent; an upload never attached is cleaned up after a day. */
      ticketId: uuid("ticket_id").references(() => supportTickets.id),
      uploadedBy: uuid("uploaded_by")
        .notNull()
        .references(() => users.id),
      /** 'employee-docs' only for screenshots carried over from the old technical issue reports. */
      bucket: text("bucket").notNull().default("support-files"),
      storagePath: text("storage_path").notNull(),
      mime: text("mime").notNull(),
      sizeBytes: integer("size_bytes"),
      sha256: text("sha256"),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      purgedAt: timestamp("purged_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("support_ticket_files_path_idx").on(t.bucket, t.storagePath),
      index("support_ticket_files_ticket_idx").on(t.ticketId),
      check("support_ticket_files_mime_chk", sql`${t.mime} in ('image/jpeg','image/png')`),
      check("support_ticket_files_bucket_chk", sql`${t.bucket} in ('support-files','employee-docs')`),
    ],
  )
  .enableRLS();

/** First-reply targets per priority, in calendar hours. One row. */
export const supportSettings = ops
  .table(
    "support_settings",
    {
      id: smallint("id").primaryKey().default(1),
      lowHours: smallint("low_hours").notNull().default(72),
      normalHours: smallint("normal_hours").notNull().default(24),
      highHours: smallint("high_hours").notNull().default(4),
      urgentHours: smallint("urgent_hours").notNull().default(1),
      updatedBy: uuid("updated_by").references(() => users.id),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      check("support_settings_single_chk", sql`${t.id} = 1`),
      check("support_settings_hours_chk", sql`${t.lowHours} between 1 and 720 and ${t.normalHours} between 1 and 720 and ${t.highHours} between 1 and 720 and ${t.urgentHours} between 1 and 720`),
    ],
  )
  .enableRLS();
