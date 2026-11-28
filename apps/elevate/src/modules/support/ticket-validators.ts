import { z } from "zod";
import { CATEGORIES, DETAILS_MAX, DETAILS_MIN, MAX_FILES, MAX_FILE_BYTES, SUBJECT_MAX, SUBJECT_MIN, needsScreenshot, needsWorkDate } from "./rules";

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
