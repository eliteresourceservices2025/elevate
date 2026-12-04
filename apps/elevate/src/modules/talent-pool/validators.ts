import { z } from "zod";
import { CONSENT_METHODS, FOLLOW_UP_ABOUT, FOLLOW_UP_CHANNELS, MAX_BULK, MAX_EVENT_MINUTES, MIN_EVENT_MINUTES, POOL_EVENT_KINDS, POOL_FILE_KINDS, POOL_OUTCOMES, POOL_SOURCES, POOL_STATUSES, MAX_SHARE_PEOPLE, SHARE_DECISIONS, SHARE_MAX_DAYS, SHARE_MIN_DAYS, SHARE_NOTE_MAX } from "./constants";

const uuid = z.string().uuid("Invalid id");
const text = (max: number) => z.string().trim().max(max);
const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const optionalText = (max: number) => z.preprocess(blankToUndefined, text(max).optional());

/** Adding or editing someone in the pool. With an id it edits; the status is only set here when the record is new. */
export const applicantSchema = z.object({
  id: uuid.optional(),
  /** When editing: the record's updatedAt as the form loaded it, so a save never silently overwrites someone else's. */
  loadedAt: z.string().datetime({ offset: true }).optional(),
  fullName: text(120).min(2, "Enter their full name"),
  email: z.preprocess(blankToUndefined, z.string().trim().toLowerCase().email("Enter a valid email").max(200).optional()),
  phone: optionalText(40),
  location: optionalText(120),
  positions: optionalText(200),
  source: z.preprocess(blankToUndefined, z.enum(POOL_SOURCES, { error: "Choose where they came from" }).optional()),
  sourceDetail: optionalText(120),
  status: z.enum(POOL_STATUSES, { error: "Choose a status" }).optional(),
  bsnRn: z.boolean().default(false),
  discDone: z.boolean().default(false),
  offerNote: optionalText(200),
  available: z.boolean().nullable().default(null),
  /** When editing: HR asked about availability again (the checked date moves even if the answer is the same). */
  availabilityAsked: z.boolean().default(false),
  notes: optionalText(4000),
});
export type ApplicantInput = z.input<typeof applicantSchema>;

export const statusSchema = z.object({ applicantId: uuid, status: z.enum(POOL_STATUSES, { error: "Choose a status" }), note: optionalText(500) });
export const bulkStatusSchema = z.object({ applicantIds: z.array(uuid).min(1, "Choose at least one person").max(MAX_BULK, `At most ${MAX_BULK} at a time`), status: z.enum(POOL_STATUSES, { error: "Choose a status" }) });

/** HR records that the applicant agreed (by phone, email, chat, in person or on the careers form) and on which day. */
export const consentSchema = z.object({
  applicantId: uuid,
  method: z.enum(CONSENT_METHODS, { error: "Choose how they agreed" }),
  at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date they agreed"),
});
export const applicantIdSchema = z.object({ applicantId: uuid });
export const applicationIdSchema = z.object({ applicationId: uuid });
export const eraseSchema = z.object({ applicantId: uuid, confirm: z.literal("ERASE", { error: "Type ERASE to confirm." }) });

export const folderSchema = z.object({
  id: uuid.optional(),
  name: text(60)
    .min(1, "Name the folder")
    .refine((v) => !/[\\/]/.test(v), "Leave out slashes"),
  clientId: z.preprocess(blankToUndefined, uuid.optional()),
});
export const folderIdSchema = z.object({ id: uuid });
export const folderMembersSchema = z.object({ folderId: uuid, add: z.array(uuid).max(MAX_BULK).default([]), remove: z.array(uuid).max(MAX_BULK).default([]) });

/** Step 1 of an upload: what the browser says it will send. Checked again against the real bytes when it is finished. */
export const requestPoolFileSchema = z.object({
  applicantId: uuid,
  kind: z.enum(POOL_FILE_KINDS, { error: "Choose what the file is" }),
  fileName: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().max(100),
  sizeBytes: z.number().int().positive("The file is empty"),
});
export const poolFileIdSchema = z.object({ id: uuid });

// ---- Interviews, system checks and follow-ups (phase 3) ---------------------------------------------------------------------

const optionalUuid = z.preprocess(blankToUndefined, uuid.optional());

/** Scheduling (or, with an id, changing) an interview or check. The time is typed in the viewer's own zone. */
export const eventSchema = z
  .object({
    id: uuid.optional(),
    applicantId: uuid,
    kind: z.enum(POOL_EVENT_KINDS, { error: "Choose what it is" }),
    startsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Choose the date and time"),
    minutes: z.coerce.number().int().min(MIN_EVENT_MINUTES, `At least ${MIN_EVENT_MINUTES} minutes`).max(MAX_EVENT_MINUTES, `At most ${MAX_EVENT_MINUTES} minutes`),
    interviewerUserId: optionalUuid,
    clientId: optionalUuid,
    location: optionalText(300),
  })
  .refine((v) => !v.clientId || v.kind === "client_interview", { message: "Only a client interview has a client", path: ["clientId"] })
  // A system check scheduled before the change (it has an id) can still be changed; a new one is refused.
  .refine((v) => v.id || v.kind !== "system_check", { message: "System checks are not scheduled. On the profile, mark Passed initial interview and system check.", path: ["kind"] });

export const outcomeSchema = z.object({ eventId: uuid, outcome: z.enum(POOL_OUTCOMES, { error: "Choose an outcome" }), remark: optionalText(500) });

export const followUpSchema = z.object({
  applicantId: uuid,
  about: z.enum(FOLLOW_UP_ABOUT, { error: "Choose what it was about" }),
  channel: z.enum(FOLLOW_UP_CHANNELS, { error: "Choose how you reached them" }),
  /** The day it happened (YYYY-MM-DD); blank means now. */
  on: z.preprocess(blankToUndefined, z.string().optional()),
  note: optionalText(500),
});

// ---- Client links (phase 4) -----------------------------------------------------------------------------------------------

const shareDays = z.coerce.number().int("Whole days only").min(SHARE_MIN_DAYS, `At least ${SHARE_MIN_DAYS} day`).max(SHARE_MAX_DAYS, `At most ${SHARE_MAX_DAYS} days`);
const sharePeople = z.array(uuid).min(1, "Choose at least one person").max(MAX_SHARE_PEOPLE, `At most ${MAX_SHARE_PEOPLE} people on one link`);
const shareFields = {
  title: text(120).min(1, "Name the link"),
  clientId: z.preprocess(blankToUndefined, uuid.optional()),
  /** A client not in ELEVATE's list, as HR writes it. */
  clientLabel: optionalText(120),
  /** Shown at the top of the link. */
  message: optionalText(1000),
  showContact: z.boolean(),
};

/** A new client link with the people on it. */
export const shareSchema = z.object({ ...shareFields, days: shareDays, applicantIds: sharePeople });
/** Changing a link's wording or the contact switch. */
export const shareEditSchema = z.object({ id: uuid, ...shareFields });
export const shareIdSchema = z.object({ id: uuid });
export const extendShareSchema = z.object({ id: uuid, days: shareDays });
export const shareItemsSchema = z.object({ shareId: uuid, applicantIds: sharePeople });
export const shareItemSchema = z.object({ shareId: uuid, applicantId: uuid });

/** A client's answer on the public link. */
export const shareResponseSchema = z.object({
  applicantId: uuid,
  decision: z.enum(SHARE_DECISIONS, { error: "Choose an answer" }),
  note: optionalText(SHARE_NOTE_MAX),
  name: optionalText(120),
});
