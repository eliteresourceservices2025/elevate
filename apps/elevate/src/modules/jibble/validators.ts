import { z } from "zod";

export const setPersonSchema = z.object({
  employeeId: z.uuid(),
  /** The email used in Jibble, the member code, or Jibble's person id; empty removes a hand-made match. The server finds the account. */
  jibblePersonId: z.preprocess((v) => (typeof v === "string" ? (v.trim() === "" ? null : v.trim()) : v), z.string().max(120, "That is too long").nullable()),
});
export const retrySchema = z.object({ logId: z.uuid() });
export const mismatchReviewSchema = z.object({ mismatchId: z.uuid(), note: z.string().trim().max(300).optional() });
export const operationRecoverySchema = z.object({ employeeId: z.uuid() });
export const pauseSchema = z.object({ paused: z.boolean() });
export const clockSourceSchema = z.object({ employeeId: z.uuid(), source: z.enum(["elevate", "jibble"]) });
/** HR closes a session that Jibble left open (the time the person really stopped, and why) and moves the person to the ELEVATE clock. */
export const closeSessionSchema = z.object({
  employeeId: z.uuid(),
  closeAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), "Enter a real date and time"),
  reason: z.string().trim().min(5, "Explain what happened in a few words").max(300, "Use 300 characters or fewer"),
});
export const importHoursSchema = z.object({ employeeId: z.uuid(), days: z.coerce.number().int().min(1, "Choose 1 to 14 days").max(14, "Choose 1 to 14 days") });
export const clientMapSchema = z.object({ kind: z.enum(["project", "activity"]), jibbleId: z.string().trim().min(1, "Enter the Jibble id").max(120, "That is too long"), clientId: z.uuid() });
export const removeClientMapSchema = z.object({ id: z.uuid() });
/** Turns Jibble off for the people named, or (no list) for everyone on the ELEVATE clock whom it is still on for. */
export const retireManySchema = z.object({ employeeIds: z.array(z.uuid()).min(1, "Choose at least one person").max(1000, "Choose 1000 people at most").optional() });
export const bulkJibbleClockSchema = z.object({ employeeIds: z.array(z.uuid()).min(1, "Choose at least one person").max(200, "Choose 200 people at most") });
/** Cleanup of people Jibble was turned off for: a list of people (or none = everyone who needs it) and, to void time, a reason. */
export const cleanupFlagsSchema = z.object({ employeeIds: z.array(z.uuid()).min(1).max(1000).optional() });
export const cleanupVoidSchema = z.object({
  employeeIds: z.array(z.uuid()).min(1, "Choose at least one person").max(200, "Choose 200 people at most"),
  reason: z.string().trim().min(5, "Explain in a few words why this Jibble time is removed").max(300, "Use 300 characters or fewer"),
});
/** HR ticks or unticks one step of the phase-out checklist for a person Jibble is off for. */
export const checklistSchema = z.object({ employeeId: z.uuid(), step: z.enum(["removed", "app"]), done: z.boolean() });
