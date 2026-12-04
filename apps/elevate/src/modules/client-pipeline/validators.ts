import { z } from "zod";
import { isValidTimeZone } from "@/lib/time";
import { DEAL_STATUSES, NOTE_MAX } from "./constants";

// One schema per form, used by the form and again by the server action (CLAUDE.md rule 5). Blank strings become null.

const blankToNull = (v: unknown) => (v === undefined || v === null || (typeof v === "string" && v.trim() === "") ? null : v);
const optionalText = (max: number) => z.preprocess(blankToNull, z.string().trim().max(max, `Use ${max} characters or fewer`).nullable());
const requiredText = (label: string, max: number) => z.string().trim().min(1, `Enter ${label}`).max(max, `Use ${max} characters or fewer`);
const uuid = z.uuid();

export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), "Enter a real date");
const optionalDate = z.preprocess(blankToNull, isoDate.nullable());

/** A website: a bare domain gets https:// in front; only http(s) addresses are kept (the link is shown as a link). */
const website = z.preprocess(
  (v) => {
    const b = blankToNull(v);
    if (typeof b !== "string") return b;
    const t = b.trim();
    return /^https?:\/\//i.test(t) ? t : `https://${t}`;
  },
  z
    .string()
    .max(200, "Use 200 characters or fewer")
    .refine((v) => {
      try {
        const u = new URL(v);
        return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".");
      } catch {
        return false;
      }
    }, "Enter a website like example.com")
    .nullable(),
);

const optionalEmail = z.preprocess(blankToNull, z.string().trim().toLowerCase().max(200).pipe(z.email("Enter a valid email address")).nullable());
const timeZone = z.preprocess(blankToNull, z.string().refine(isValidTimeZone, "Choose a valid time zone").nullable());
const note = optionalText(NOTE_MAX);
/** A new deal starts at any status but Placed: placing asks for the VAs, so it is a status change on an existing deal. */
const startStatus = z
  .enum(DEAL_STATUSES)
  .default("initial_meeting")
  .refine((s) => s !== "placed", "Add the deal first, then change its status to Placed and choose the VAs");

/**
 * How many VAs, as a number of halves: "1" -> 2, "0.5" -> 1, "2.5" -> 5. Whole numbers and halves only, more than 0, at most 1000.
 * Anything else ("3-2", "6-100") is refused with a reason instead of guessed.
 */
export const vaCount = z.preprocess(
  (v) => (typeof v === "string" ? v.trim() : v),
  z.union([z.number(), z.string()]).transform((v, ctx) => {
    const n = typeof v === "number" ? v : /^\d{1,4}(\.(0|5))?$/.test(v) ? Number(v) : Number.NaN;
    if (!Number.isFinite(n) || n <= 0 || n > 1000 || !Number.isInteger(n * 2)) {
      ctx.addIssue({ code: "custom", message: "Enter how many VAs: a whole number or a half (0.5, 1, 2.5)" });
      return z.NEVER;
    }
    return Math.round(n * 2);
  }),
);

export const formatVaHalves = (halves: number): string => (halves % 2 === 0 ? String(halves / 2) : (halves / 2).toFixed(1));

export const prospectFields = z.object({
  businessName: requiredText("the business name", 120),
  contactName: optionalText(120),
  address: optionalText(300),
  phone: optionalText(40),
  email: optionalEmail,
  website,
  industry: optionalText(80),
  timeZone,
  /** How many VAs the client needs in all (optional), in halves like a deal's count. */
  vasNeeded: z.preprocess(blankToNull, vaCount.nullable()),
  notes: note,
});
export const createProspectSchema = prospectFields.extend({
  /** The first deal, made with the prospect (most prospects start with one request). */
  firstDeal: z
    .object({ roleTitle: requiredText("the role", 120), vaCount, status: startStatus, statusOn: optionalDate })
    .nullable()
    .default(null),
});
export const updateProspectSchema = prospectFields.extend({ prospectId: uuid });
export const archiveProspectSchema = z.object({ prospectId: uuid });

export const dealFields = z.object({
  roleTitle: requiredText("the role", 120),
  roleNotes: note,
  vaCount,
  expectedStartDate: optionalDate,
  nextFollowUpDate: optionalDate,
});
export const createDealSchema = dealFields.extend({ prospectId: uuid, status: startStatus, statusOn: optionalDate });
export const updateDealSchema = dealFields.extend({ dealId: uuid });
export const archiveDealSchema = z.object({ dealId: uuid });
export const setFollowUpSchema = z.object({ dealId: uuid, nextFollowUpDate: optionalDate });

/**
 * A status change: the day it happened (blank = today), an optional note. Placed also takes the people placed (from People) and the
 * real client: an existing one (`clientId`), or a new one made from the prospect's name and zone (`createClient`), or neither for now.
 */
export const changeStatusSchema = z
  .object({
    dealId: uuid,
    status: z.enum(DEAL_STATUSES),
    happenedOn: optionalDate,
    note,
    employeeIds: z.array(uuid).max(50).default([]),
    clientId: z.preprocess(blankToNull, uuid.nullable()).default(null),
    createClient: z.boolean().default(false),
  })
  .refine((v) => !(v.clientId && v.createClient), { message: "Choose an existing client or create one, not both", path: ["clientId"] });

export const removePlacementSchema = z.object({ placementId: uuid });
export const linkClientSchema = z.object({ prospectId: uuid, clientId: z.preprocess(blankToNull, uuid.nullable()) });
export const createOpeningFromDealSchema = z.object({ dealId: uuid });

export type ChangeStatusInput = z.infer<typeof changeStatusSchema>;
