import { z } from "zod";
import { BOARD_DESCRIPTION_MAX, BOARD_NAME_MAX, BOARD_NAME_MIN, COLUMN_NAME_MAX, LABEL_NAME_MAX, LABEL_TONES, MEMBER_ROLES } from "./rules";

// One schema per projects action, used by the forms and the server.

const id = z.uuid();
const boardName = z.string().trim().min(BOARD_NAME_MIN, `Give the board a name of ${BOARD_NAME_MIN} characters or more`).max(BOARD_NAME_MAX, `Use ${BOARD_NAME_MAX} characters or fewer`);
const boardDescription = z.string().trim().max(BOARD_DESCRIPTION_MAX, `Use ${BOARD_DESCRIPTION_MAX.toLocaleString("en-US")} characters or fewer`).default("");
const columnName = z.string().trim().min(1, "Give the column a name").max(COLUMN_NAME_MAX, `Use ${COLUMN_NAME_MAX} characters or fewer`);
const labelName = z.string().trim().min(1, "Give the label a name").max(LABEL_NAME_MAX, `Use ${LABEL_NAME_MAX} characters or fewer`);
const tone = z.enum(LABEL_TONES, "Choose a colour");

export const createBoardSchema = z.object({ name: boardName, description: boardDescription });
export const updateBoardSchema = createBoardSchema.extend({ boardId: id });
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
