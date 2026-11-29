import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { ops } from "@/modules/audit/schema";
import { users } from "@/modules/core/schema";
import { supportTickets } from "@/modules/support/schema";

// Boards for internal staff (docs/superpowers/specs/2026-11-27-projects-and-support-design.md). Names and titles are plain text so they
// can be sorted; card descriptions, checklist items and comments are encrypted. Nothing is deleted: boards, columns and cards are
// archived, comments and files are marked removed (database triggers in the _guards migration, which also gives every `rank` the "C"
// collation so the database orders cards the way the app does). Never client or patient information.

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const at = (name: string) => timestamp(name, { withTimezone: true });
const userRef = (name: string) => uuid(name).references(() => users.id);

export const boards = ops
  .table(
    "boards",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      name: text("name").notNull(),
      description: text("description").notNull().default(""),
      /** Goes up with every change on the board, so an open screen can ask cheaply whether to reload. */
      version: integer("version").notNull().default(1),
      createdBy: userRef("created_by").notNull(),
      createdAt: createdAt(),
      updatedAt: at("updated_at").notNull().defaultNow(),
      archivedAt: at("archived_at"),
    },
    (t) => [check("boards_name_chk", sql`length(${t.name}) between 3 and 80`), check("boards_description_chk", sql`length(${t.description}) <= 2000`)],
  )
  .enableRLS();

export const boardMembers = ops
  .table(
    "board_members",
    {
      boardId: uuid("board_id")
        .notNull()
        .references(() => boards.id),
      userId: userRef("user_id").notNull(),
      role: text("role").notNull(),
      createdAt: createdAt(),
    },
    (t) => [primaryKey({ columns: [t.boardId, t.userId] }), index("board_members_user_idx").on(t.userId), check("board_members_role_chk", sql`${t.role} in ('owner','editor','viewer')`)],
  )
  .enableRLS();

export const boardColumns = ops
  .table(
    "board_columns",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      boardId: uuid("board_id")
        .notNull()
        .references(() => boards.id),
      name: text("name").notNull(),
      rank: text("rank").notNull(),
      /** A card in this column counts as done. */
      isDone: boolean("is_done").notNull().default(false),
      archivedAt: at("archived_at"),
    },
    (t) => [
      unique("board_columns_board_id_unq").on(t.boardId, t.id),
      check("board_columns_name_chk", sql`length(${t.name}) between 1 and 40`),
    ],
  )
  .enableRLS();

export const cards = ops
  .table(
    "cards",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      boardId: uuid("board_id")
        .notNull()
        .references(() => boards.id),
      columnId: uuid("column_id").notNull(),
      rank: text("rank").notNull(),
      title: text("title").notNull(),
      /** Encrypted, context `card:<id>:description`. */
      descriptionEnc: text("description_enc"),
      priority: text("priority").notNull().default("normal"),
      startDate: date("start_date", { mode: "string" }),
      dueDate: date("due_date", { mode: "string" }),
      completedAt: at("completed_at"),
      /** The support ticket this task was made from. The link lives here only. */
      ticketId: uuid("ticket_id").references(() => supportTickets.id),
      /** The due date the assignees were last reminded about. */
      dueNotifiedOn: date("due_notified_on", { mode: "string" }),
      createdBy: userRef("created_by").notNull(),
      createdAt: createdAt(),
      updatedAt: at("updated_at").notNull().defaultNow(),
      archivedAt: at("archived_at"),
    },
    (t) => [
      // A card can only sit in a column of its own board.
      foreignKey({ columns: [t.boardId, t.columnId], foreignColumns: [boardColumns.boardId, boardColumns.id], name: "cards_column_of_board_fk" }),
      index("cards_board_idx").on(t.boardId, t.columnId, t.rank),
      index("cards_due_idx").on(t.dueDate),
      uniqueIndex("cards_live_ticket_idx").on(t.ticketId).where(sql`${t.ticketId} is not null and ${t.archivedAt} is null`),
      check("cards_title_chk", sql`length(${t.title}) between 3 and 140`),
      check("cards_priority_chk", sql`${t.priority} in ('low','normal','high','urgent')`),
    ],
  )
  .enableRLS();

const cardRef = () =>
  uuid("card_id")
    .notNull()
    .references(() => cards.id);

export const cardAssignees = ops
  .table(
    "card_assignees",
    { cardId: cardRef(), userId: userRef("user_id").notNull(), createdAt: createdAt() },
    (t) => [primaryKey({ columns: [t.cardId, t.userId] }), index("card_assignees_user_idx").on(t.userId)],
  )
  .enableRLS();

export const boardLabels = ops
  .table(
    "board_labels",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      boardId: uuid("board_id")
        .notNull()
        .references(() => boards.id),
      name: text("name").notNull(),
      tone: text("tone").notNull().default("neutral"),
      archivedAt: at("archived_at"),
    },
    (t) => [
      index("board_labels_board_idx").on(t.boardId),
      check("board_labels_name_chk", sql`length(${t.name}) between 1 and 30`),
      check("board_labels_tone_chk", sql`${t.tone} in ('neutral','success','warning','info','destructive')`),
    ],
  )
  .enableRLS();

export const cardLabels = ops
  .table(
    "card_labels",
    {
      cardId: cardRef(),
      labelId: uuid("label_id")
        .notNull()
        .references(() => boardLabels.id),
    },
    (t) => [primaryKey({ columns: [t.cardId, t.labelId] })],
  )
  .enableRLS();

export const cardChecklistItems = ops
  .table(
    "card_checklist_items",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      cardId: cardRef(),
      /** Encrypted, context `card_item:<id>`. */
      textEnc: text("text_enc").notNull(),
      rank: text("rank").notNull(),
      doneAt: at("done_at"),
      doneBy: userRef("done_by"),
      removedAt: at("removed_at"),
      createdAt: createdAt(),
    },
    (t) => [index("card_checklist_items_card_idx").on(t.cardId)],
  )
  .enableRLS();

export const cardWatchers = ops
  .table(
    "card_watchers",
    { cardId: cardRef(), userId: userRef("user_id").notNull(), createdAt: createdAt() },
    (t) => [primaryKey({ columns: [t.cardId, t.userId] })],
  )
  .enableRLS();

/** Insert-only; only the removed mark is ever set. The newest revision is what shows. */
export const cardComments = ops
  .table(
    "card_comments",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      cardId: cardRef(),
      authorUserId: userRef("author_user_id").notNull(),
      /** Encrypted, context `card_comment:<id>`. */
      bodyEnc: text("body_enc").notNull(),
      createdAt: createdAt(),
      removedAt: at("removed_at"),
    },
    (t) => [index("card_comments_card_idx").on(t.cardId, t.createdAt)],
  )
  .enableRLS();

export const cardCommentRevisions = ops
  .table(
    "card_comment_revisions",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      commentId: uuid("comment_id")
        .notNull()
        .references(() => cardComments.id),
      /** Encrypted, context `card_comment_rev:<commentId>:<id>`. */
      bodyEnc: text("body_enc").notNull(),
      createdAt: createdAt(),
    },
    (t) => [index("card_comment_revisions_idx").on(t.commentId, t.createdAt)],
  )
  .enableRLS();

/** What happened to a card. Append-only; values are slugs, dates and ids, never text. */
export const cardEvents = ops
  .table(
    "card_events",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      cardId: cardRef(),
      actorUserId: userRef("actor_user_id"),
      kind: text("kind").notNull(),
      fromValue: text("from_value"),
      toValue: text("to_value"),
      createdAt: createdAt(),
    },
    (t) => [index("card_events_card_idx").on(t.cardId, t.createdAt)],
  )
  .enableRLS();

/**
 * Saved board templates (the built-in ones are code, in builtin-templates.ts). What one holds is encrypted and written once: to change it,
 * save a board again. Everyone who can make a board reads them. Archived, never deleted.
 */
export const boardTemplates = ops
  .table(
    "board_templates",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      name: text("name").notNull(),
      description: text("description").notNull().default(""),
      /** What the key date is called when a board is made, for example "Last working day". */
      dateLabel: text("date_label").notNull(),
      /** Encrypted JSON (templateContentSchema), context `board_template:<id>`. */
      contentEnc: text("content_enc").notNull(),
      createdBy: userRef("created_by").notNull(),
      createdAt: createdAt(),
      updatedAt: at("updated_at").notNull().defaultNow(),
      archivedAt: at("archived_at"),
    },
    (t) => [
      uniqueIndex("board_templates_live_name_idx").on(sql`lower(${t.name})`).where(sql`${t.archivedAt} is null`),
      check("board_templates_name_chk", sql`length(${t.name}) between 3 and 80`),
      check("board_templates_description_chk", sql`length(${t.description}) <= 300`),
      check("board_templates_date_label_chk", sql`length(${t.dateLabel}) between 1 and 40`),
    ],
  )
  .enableRLS();

/** Files on a card, in the private bucket `project-files`. An upload not finished (no sha256) is cleaned up after a day. */
export const cardFiles = ops
  .table(
    "card_files",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      cardId: cardRef(),
      uploadedBy: userRef("uploaded_by").notNull(),
      storagePath: text("storage_path").notNull(),
      fileName: text("file_name").notNull(),
      mime: text("mime").notNull(),
      sizeBytes: integer("size_bytes"),
      sha256: text("sha256"),
      createdAt: createdAt(),
      removedAt: at("removed_at"),
    },
    (t) => [uniqueIndex("card_files_path_idx").on(t.storagePath), index("card_files_card_idx").on(t.cardId)],
  )
  .enableRLS();
