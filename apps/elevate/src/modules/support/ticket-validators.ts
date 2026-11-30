import { z } from "zod";
import { CATEGORIES, DETAILS_MAX, DETAILS_MIN, MAX_FILES, MAX_FILE_BYTES, PRIORITIES, STATUSES, SUBJECT_MAX, SUBJECT_MIN, needsScreenshot, needsWorkDate } from "./rules";

// One schema per Support desk action, used by the form and the server.

const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

export const ticketUploadSchema = z.object({
  mime: z.enum(["image/jpeg", "image/png"], "Use a JPG or PNG picture"),
  size: z.number().int().min(1).max(MAX_FILE_BYTES, "Each screenshot must be 5 MB or smaller"),
});

export const createTicketSchema = z
  .object({
    category: z.enum(CATEGORIES, "Choose what you need help with"),
    subject: z.string().trim().min(SUBJECT_MIN, "Give it a short title").max(SUBJECT_MAX, `Use ${SUBJECT_MAX} characters or fewer`),
    details: z.string().trim().min(DETAILS_MIN, "Tell us a little more so we can help").max(DETAILS_MAX, `Use ${DETAILS_MAX.toLocaleString("en-US")} characters or fewer`),
    workDate: z.preprocess(blankToUndefined, z.iso.date("Choose the day it affected").optional()),
    fileIds: z.array(z.uuid()).max(MAX_FILES, `Attach ${MAX_FILES} screenshots at most`).default([]),
  })
  .superRefine((v, ctx) => {
    if (needsWorkDate(v.category) && !v.workDate) ctx.addIssue({ code: "custom", path: ["workDate"], message: "Choose the day it affected" });
    if (needsScreenshot(v.category) && v.fileIds.length === 0) ctx.addIssue({ code: "custom", path: ["fileIds"], message: "Attach a screenshot that shows the problem" });
  });

export const replySchema = z.object({
  ticketId: z.uuid(),
  body: z.string().trim().min(1, "Write a message").max(DETAILS_MAX, `Use ${DETAILS_MAX.toLocaleString("en-US")} characters or fewer`),
  internal: z.boolean().default(false),
});

export const updateTicketSchema = z
  .object({
    ticketId: z.uuid(),
    status: z.enum(["open", "waiting_on_requester", "resolved"]).optional(),
    priority: z.enum(PRIORITIES).optional(),
    category: z.enum(CATEGORIES).optional(),
    assigneeUserId: z.uuid().nullable().optional(),
  })
  .refine((v) => v.status !== undefined || v.priority !== undefined || v.category !== undefined || v.assigneeUserId !== undefined, "Nothing to change.");

export const ticketRefSchema = z.object({ ticketId: z.uuid() });
export const linkCorrectionSchema = z.object({ ticketId: z.uuid(), correctionId: z.uuid().nullable() });
export const ticketFileSchema = z.object({ fileId: z.uuid() });

const pageNumber = z.number().int().min(1).max(10_000).default(1);
const pageSize = z.number().int().min(1).max(100).default(25);
export const myTicketsSchema = z.object({ page: pageNumber, pageSize });
export const deskSchema = z.object({
  view: z.enum(["mine", "unassigned", "open"]).default("open"),
  category: z.enum(CATEGORIES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  status: z.enum(STATUSES).optional(),
  page: pageNumber,
  pageSize,
});
