import { z } from "zod";
import { MAX_FILE_BYTES, kindFromMime } from "@/modules/documents/files";
import { BUILTIN_KEYS } from "./builtin-templates";
import { BAD_CARD_FILE } from "./file-rules";
import { TEMPLATE_DATE_LABEL_MAX, TEMPLATE_DESCRIPTION_MAX, TEMPLATE_NAME_MAX, TEMPLATE_NAME_MIN } from "./rules";
import { BOARD_DESCRIPTION_MAX, BOARD_NAME_MAX, BOARD_NAME_MIN, CARD_DESCRIPTION_MAX, CARD_TITLE_MAX, CARD_TITLE_MIN, COLUMN_NAME_MAX, ITEM_MAX, COMMENT_MAX, LABEL_NAME_MAX, LABEL_TONES, MAX_ASSIGNEES, MAX_LABELS, MEMBER_ROLES, PRIORITIES } from "./rules";

// One schema per projects action, used by the forms and the server.

const id = z.uuid();
const boardName = z.string().trim().min(BOARD_NAME_MIN, `Give the board a name of ${BOARD_NAME_MIN} characters or more`).max(BOARD_NAME_MAX, `Use ${BOARD_NAME_MAX} characters or fewer`);
const boardDescription = z.string().trim().max(BOARD_DESCRIPTION_MAX, `Use ${BOARD_DESCRIPTION_MAX.toLocaleString("en-US")} characters or fewer`).default("");
const columnName = z.string().trim().min(1, "Give the column a name").max(COLUMN_NAME_MAX, `Use ${COLUMN_NAME_MAX} characters or fewer`);
const labelName = z.string().trim().min(1, "Give the label a name").max(LABEL_NAME_MAX, `Use ${LABEL_NAME_MAX} characters or fewer`);
const tone = z.enum(LABEL_TONES, "Choose a colour");

const boardFields = z.object({ name: boardName, description: boardDescription });
export const templateRef = z.union([z.uuid(), z.enum(BUILTIN_KEYS)], "Choose a template");
/** The day a template's due dates are counted from. */
export const keyDate = z.iso.date("Choose a date").refine((d) => d >= "2000-01-01" && d <= "2100-12-31", "Choose a date between 2000 and 2100");
export const createBoardSchema = boardFields.extend({ template: z.object({ id: templateRef, keyDate }).optional() });
export const updateBoardSchema = boardFields.extend({ boardId: id });
export const boardRefSchema = z.object({ boardId: id });
export const memberSchema = z.object({ boardId: id, userId: id, role: z.enum(MEMBER_ROLES, "Choose a role") });
export const memberRefSchema = z.object({ boardId: id, userId: id });
export const addColumnSchema = z.object({ boardId: id, name: columnName });
export const renameColumnSchema = z.object({ columnId: id, name: columnName });
export const moveColumnSchema = z.object({ columnId: id, beforeColumnId: id.nullable() });
export const columnDoneSchema = z.object({ columnId: id, isDone: z.boolean() });
export const columnRefSchema = z.object({ columnId: id });
export const addLabelSchema = z.object({ boardId: id, name: labelName, tone });
export const updateLabelSchema = z.object({ labelId: id, name: labelName, tone });
export const labelRefSchema = z.object({ labelId: id });
export const boardListSchema = z.object({ archived: z.boolean().default(false) });

export const cardTitle = z.string().trim().min(CARD_TITLE_MIN, `Give the task a title of ${CARD_TITLE_MIN} characters or more`).max(CARD_TITLE_MAX, `Use ${CARD_TITLE_MAX} characters or fewer`);
const day = z.iso.date("Choose a date").nullable();

export const createCardSchema = z.object({ boardId: id, columnId: id, title: cardTitle });
export const updateCardSchema = z.object({
  cardId: id,
  title: cardTitle.optional(),
  description: z.string().trim().max(CARD_DESCRIPTION_MAX, `Use ${CARD_DESCRIPTION_MAX.toLocaleString("en-US")} characters or fewer`).optional(),
  priority: z.enum(PRIORITIES).optional(),
  startDate: day.optional(),
  dueDate: day.optional(),
  labelIds: z.array(id).max(MAX_LABELS).optional(),
});
export const moveCardSchema = z.object({ cardId: id, columnId: id, beforeCardId: id.nullable() });
export const cardRefSchema = z.object({ cardId: id });
export const assigneesSchema = z.object({ cardId: id, userIds: z.array(id).max(MAX_ASSIGNEES, `Assign ${MAX_ASSIGNEES} people at most`) });
export const addItemSchema = z.object({ cardId: id, text: z.string().trim().min(1, "Write the item").max(ITEM_MAX, `Use ${ITEM_MAX} characters or fewer`) });
export const tickItemSchema = z.object({ itemId: id, done: z.boolean() });
export const itemRefSchema = z.object({ itemId: id });

const commentBody = z.string().trim().min(1, "Write a comment").max(COMMENT_MAX, `Use ${COMMENT_MAX.toLocaleString("en-US")} characters or fewer`);
export const addCommentSchema = z.object({ cardId: id, body: commentBody });
export const editCommentSchema = z.object({ commentId: id, body: commentBody });
export const commentRefSchema = z.object({ commentId: id });
export const watchingSchema = z.object({ cardId: id, watching: z.boolean() });

export const cardUploadSchema = z.object({
  cardId: id,
  name: z.string().min(1).max(255),
  mime: z.string().refine((m) => kindFromMime(m) !== null, BAD_CARD_FILE),
  size: z.number().int().min(1, BAD_CARD_FILE).max(MAX_FILE_BYTES, BAD_CARD_FILE),
});
export const fileRefSchema = z.object({ fileId: id });

export const cardFromTicketSchema = z.object({ ticketId: id, boardId: id, columnId: id, title: cardTitle });

export const CARD_SORTS = ["column", "-column", "card", "-card", "assigned", "-assigned", "due", "-due", "priority", "-priority"] as const;
/** The month is checked against today by parseMonth, so anything may arrive here. */
export const calendarSchema = z.object({ boardId: id, month: z.unknown() });

/** The range and zoom are settled against today by timeline.ts, so anything may arrive here. */
export const timelineSchema = z.object({ boardId: id, from: z.unknown(), zoom: z.unknown() });

export const cardListSchema = z.object({
  boardId: id,
  sort: z.enum(CARD_SORTS).catch("column").default("column"),
  page: z.number().int().min(1).max(10_000).default(1),
  pageSize: z.number().int().min(1).max(100).default(25),
});

const templateFields = {
  name: z.string().trim().min(TEMPLATE_NAME_MIN, `Give the template a name of ${TEMPLATE_NAME_MIN} characters or more`).max(TEMPLATE_NAME_MAX, `Use ${TEMPLATE_NAME_MAX} characters or fewer`),
  description: z.string().trim().max(TEMPLATE_DESCRIPTION_MAX, `Use ${TEMPLATE_DESCRIPTION_MAX} characters or fewer`).default(""),
  dateLabel: z.string().trim().min(1, "Say what the key date is").max(TEMPLATE_DATE_LABEL_MAX, `Use ${TEMPLATE_DATE_LABEL_MAX} characters or fewer`),
};
export const previewTemplateSchema = z.object({ boardId: id, keyDate });
/** `version` is the board's version the preview was read at: a board changed since then is not saved. */
export const saveTemplateSchema = z.object({ boardId: id, keyDate, version: z.number().int().min(1), ...templateFields });
export const updateTemplateSchema = z.object({ templateId: templateRef, ...templateFields });
export const templateIdSchema = z.object({ templateId: templateRef });
