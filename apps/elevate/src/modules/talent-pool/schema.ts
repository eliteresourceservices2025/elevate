import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { users } from "@/modules/core/schema";
import { clients } from "@/modules/people/schema";
// Only the schema object is shared with recruiting; this module never reads or writes recruiting's tables directly.
import { talent } from "@/modules/recruiting/schema";

// The applicant pool (docs/modules/talent-pool.md). People HR keeps on hand to put forward to clients. Nothing is deleted (archive,
// or the privacy erase that blanks personal data); status history is append-only (database triggers, migration 0188).

export const poolApplicants = talent
  .table(
    "pool_applicants",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      fullName: text("full_name").notNull(),
      /** Optional: a few people reach HR without one. Unique (any letter case) among records that are not archived or erased. */
      email: text("email"),
      phone: text("phone"),
      location: text("location"),
      /** The roles they fit, as HR writes them ("Med VA / Prior auth"). */
      positions: text("positions"),
      source: text("source"),
      /** For example who referred them. */
      sourceDetail: text("source_detail"),
      status: text("status").notNull().default("pending_vr"),
      bsnRn: boolean("bsn_rn").notNull().default(false),
      discDone: boolean("disc_done").notNull().default(false),
      /** A free-text note about the rate discussed. Pay is never a number here. */
      offerNote: text("offer_note"),
      /** Whether they said they are available, and when HR last asked. Null = not asked. */
      available: boolean("available"),
      availabilityCheckedAt: timestamp("availability_checked_at", { withTimezone: true }),
      notes: text("notes"),
      /** The applicant agreed to be kept in the pool and shown to clients: when, who recorded it, how, and until when it lasts. */
      consentAt: timestamp("consent_at", { withTimezone: true }),
      consentBy: uuid("consent_by").references(() => users.id),
      consentMethod: text("consent_method"),
      consentExpiresAt: timestamp("consent_expires_at", { withTimezone: true }),
      /** The careers applicant this record came from, if any (talent.candidates). */
      candidateId: uuid("candidate_id"),
      createdBy: uuid("created_by").references(() => users.id),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
      archivedAt: timestamp("archived_at", { withTimezone: true }),
      /** Set when the personal data was erased (privacy request or retention). */
      anonymizedAt: timestamp("anonymized_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("pool_applicants_email_idx").on(sql`lower(${t.email})`).where(sql`${t.archivedAt} is null and ${t.anonymizedAt} is null and ${t.email} is not null`),
      index("pool_applicants_status_idx").on(t.status, t.createdAt),
      index("pool_applicants_name_idx").on(sql`lower(${t.fullName})`),
      check("pool_applicants_status_chk", sql`${t.status} in ('active_pool','pending_vr','pending_portfolio','pending_system_check','withdrew','failed_client_interview','hired','not_qualified')`),
      check("pool_applicants_source_chk", sql`${t.source} is null or ${t.source} in ('jobstreet','facebook','referral','email','careers_page','talenthr','indeed','linkedin','other')`),
      check(
        "pool_applicants_consent_chk",
        sql`(${t.consentAt} is null and ${t.consentBy} is null and ${t.consentMethod} is null and ${t.consentExpiresAt} is null) or (${t.consentAt} is not null and ${t.consentMethod} is not null and ${t.consentMethod} in ('phone','email','chat','in_person','careers_form') and ${t.consentExpiresAt} is not null)`,
      ),
    ],
  )
  .enableRLS();

/** Every status change. Append-only. */
export const poolStatusHistory = talent
  .table(
    "pool_status_history",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      applicantId: uuid("applicant_id")
        .notNull()
        .references(() => poolApplicants.id),
      fromStatus: text("from_status"),
      toStatus: text("to_status").notNull(),
      byUserId: uuid("by_user_id").references(() => users.id),
      note: text("note"),
      at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [index("pool_status_history_applicant_idx").on(t.applicantId, t.at)],
  )
  .enableRLS();

/** Folders HR sorts people into (a client's name, or a role such as "Medical VA"). One person can be in several. */
export const poolFolders = talent
  .table(
    "pool_folders",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      name: text("name").notNull(),
      clientId: uuid("client_id").references(() => clients.id),
      createdBy: uuid("created_by").references(() => users.id),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      archivedAt: timestamp("archived_at", { withTimezone: true }),
    },
    (t) => [uniqueIndex("pool_folders_name_idx").on(sql`lower(${t.name})`).where(sql`${t.archivedAt} is null`)],
  )
  .enableRLS();

export const poolFolderMembers = talent
  .table(
    "pool_folder_members",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      folderId: uuid("folder_id")
        .notNull()
        .references(() => poolFolders.id),
      applicantId: uuid("applicant_id")
        .notNull()
        .references(() => poolApplicants.id),
      addedBy: uuid("added_by").references(() => users.id),
      addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
      removedAt: timestamp("removed_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("pool_folder_members_active_idx").on(t.folderId, t.applicantId).where(sql`${t.removedAt} is null`),
      index("pool_folder_members_applicant_idx").on(t.applicantId),
    ],
  )
  .enableRLS();

/**
 * A resume, portfolio or video resume of someone in the pool (phase 2). Uploaded in three steps: a pending row with a one-time
 * token, the browser's upload, then the server's byte check that makes it active. Active files are archived, never deleted; an
 * erase marks them erased and removes the stored object (storage_removed_at). Only a pending row may be deleted.
 */
export const poolFiles = talent
  .table(
    "pool_files",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      applicantId: uuid("applicant_id")
        .notNull()
        .references(() => poolApplicants.id),
      kind: text("kind").notNull(),
      bucket: text("bucket").notNull(),
      path: text("path").notNull(),
      fileName: text("file_name").notNull(),
      mimeType: text("mime_type").notNull(),
      sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
      sha256: text("sha256").notNull().default(""),
      state: text("state").notNull().default("pending"),
      uploadedBy: uuid("uploaded_by").references(() => users.id),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      archivedAt: timestamp("archived_at", { withTimezone: true }),
      storageRemovedAt: timestamp("storage_removed_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("pool_files_path_idx").on(t.path),
      index("pool_files_active_idx").on(t.applicantId, t.kind).where(sql`${t.state} = 'active'`),
      check("pool_files_kind_chk", sql`${t.kind} in ('resume','portfolio','video')`),
      check("pool_files_state_chk", sql`${t.state} in ('pending','active','archived','erased')`),
    ],
  )
  .enableRLS();

/**
 * An initial interview, system check or client interview (phase 3). Never deleted; its person and kind never change (migration
 * 0194). The time and people can be edited while it is open; each outcome change is kept in pool_event_history.
 */
export const poolEvents = talent
  .table(
    "pool_events",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      applicantId: uuid("applicant_id")
        .notNull()
        .references(() => poolApplicants.id),
      kind: text("kind").notNull(),
      startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
      minutes: integer("minutes").notNull().default(30),
      interviewerUserId: uuid("interviewer_user_id").references(() => users.id),
      /** Client interviews only. */
      clientId: uuid("client_id").references(() => clients.id),
      /** Where it happens: a meeting link or a place, as HR writes it. */
      location: text("location"),
      outcome: text("outcome").notNull().default("scheduled"),
      /** The remark that came with the latest outcome. */
      remarks: text("remarks"),
      createdBy: uuid("created_by").references(() => users.id),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      index("pool_events_starts_idx").on(t.startsAt),
      index("pool_events_applicant_idx").on(t.applicantId, t.startsAt),
      check("pool_events_kind_chk", sql`${t.kind} in ('initial_interview','system_check','client_interview')`),
      check("pool_events_minutes_chk", sql`${t.minutes} between 5 and 480`),
      check("pool_events_client_chk", sql`${t.clientId} is null or ${t.kind} = 'client_interview'`),
      check(
        "pool_events_outcome_chk",
        sql`${t.outcome} in ('scheduled','confirmed','no_show','rescheduled','cancelled') or (${t.kind} = 'system_check' and ${t.outcome} in ('sc_pass','sc_needs_upgrade','sc_mac')) or (${t.kind} <> 'system_check' and ${t.outcome} in ('pass','fail'))`,
      ),
    ],
  )
  .enableRLS();

/** Every outcome change of an event, with who and the remark. Append-only (an erase may blank the remark). */
export const poolEventHistory = talent
  .table(
    "pool_event_history",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      eventId: uuid("event_id")
        .notNull()
        .references(() => poolEvents.id),
      applicantId: uuid("applicant_id")
        .notNull()
        .references(() => poolApplicants.id),
      fromOutcome: text("from_outcome"),
      toOutcome: text("to_outcome").notNull(),
      remark: text("remark"),
      byUserId: uuid("by_user_id").references(() => users.id),
      at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [index("pool_event_history_event_idx").on(t.eventId, t.at), index("pool_event_history_applicant_idx").on(t.applicantId)],
  )
  .enableRLS();

/** A follow-up HR sent (about the video resume, a system check, availability...). Append-only (an erase may blank the note). */
export const poolFollowUps = talent
  .table(
    "pool_follow_ups",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      applicantId: uuid("applicant_id")
        .notNull()
        .references(() => poolApplicants.id),
      about: text("about").notNull(),
      channel: text("channel").notNull(),
      /** When it happened (a day HR picked is stored at 12:00 UTC). */
      at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
      note: text("note"),
      byUserId: uuid("by_user_id").references(() => users.id),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      index("pool_follow_ups_applicant_idx").on(t.applicantId, t.at),
      check("pool_follow_ups_about_chk", sql`${t.about} in ('vr','portfolio','system_check','availability','documents','other')`),
      check("pool_follow_ups_channel_chk", sql`${t.channel} in ('email','sms','whatsapp','call')`),
    ],
  )
  .enableRLS();

/**
 * A link that shows chosen people to a client without an account (phase 4). Only the SHA-256 of its token is stored. Never deleted:
 * HR turns it off (revoked_at) or lets it expire (migration 0196).
 */
export const poolShares = talent
  .table(
    "pool_shares",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      title: text("title").notNull(),
      clientId: uuid("client_id").references(() => clients.id),
      /** A client not in ELEVATE's list, as HR writes it. */
      clientLabel: text("client_label"),
      tokenHash: text("token_hash").notNull(),
      showContact: boolean("show_contact").notNull().default(true),
      message: text("message"),
      expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
      revokedAt: timestamp("revoked_at", { withTimezone: true }),
      createdBy: uuid("created_by").references(() => users.id),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
      lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
      viewCount: integer("view_count").notNull().default(0),
    },
    (t) => [uniqueIndex("pool_shares_token_idx").on(t.tokenHash), index("pool_shares_created_idx").on(t.createdAt)],
  )
  .enableRLS();

/** A person on a client link, with the resume and video picked when they were added. Removing them sets removed_at. */
export const poolShareItems = talent
  .table(
    "pool_share_items",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      shareId: uuid("share_id")
        .notNull()
        .references(() => poolShares.id),
      applicantId: uuid("applicant_id")
        .notNull()
        .references(() => poolApplicants.id),
      sortOrder: integer("sort_order").notNull().default(0),
      resumeFileId: uuid("resume_file_id").references(() => poolFiles.id),
      videoFileId: uuid("video_file_id").references(() => poolFiles.id),
      addedBy: uuid("added_by").references(() => users.id),
      addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
      removedAt: timestamp("removed_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("pool_share_items_active_idx").on(t.shareId, t.applicantId).where(sql`${t.removedAt} is null`),
      index("pool_share_items_applicant_idx").on(t.applicantId),
    ],
  )
  .enableRLS();

/** A client's answer about one person on a link. Append-only; the latest per person counts. No IP or browser is kept here. */
export const poolShareResponses = talent
  .table(
    "pool_share_responses",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      shareId: uuid("share_id")
        .notNull()
        .references(() => poolShares.id),
      applicantId: uuid("applicant_id")
        .notNull()
        .references(() => poolApplicants.id),
      decision: text("decision").notNull(),
      note: text("note"),
      /** The name the client typed, if any. */
      responderName: text("responder_name"),
      at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [index("pool_share_responses_share_idx").on(t.shareId, t.applicantId, t.at), index("pool_share_responses_applicant_idx").on(t.applicantId), check("pool_share_responses_decision_chk", sql`${t.decision} in ('interview','not_fit')`)],
  )
  .enableRLS();
