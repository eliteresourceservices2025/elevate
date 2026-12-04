"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { fail, runAction, type ActionResult } from "@/lib/run-action";
import {
  archiveDealIn,
  archiveProspectIn,
  changeStatusIn,
  createDealIn,
  createOpeningFromDealIn,
  createProspectIn,
  linkClientIn,
  removePlacementIn,
  setFollowUpIn,
  updateDealIn,
  updateProspectIn,
} from "./service";
import {
  archiveDealSchema,
  archiveProspectSchema,
  changeStatusSchema,
  createDealSchema,
  createOpeningFromDealSchema,
  createProspectSchema,
  linkClientSchema,
  removePlacementSchema,
  setFollowUpSchema,
  updateDealSchema,
  updateProspectSchema,
} from "./validators";

// Every action: requireUser() first, then authorize() inside runAction, then Zod. Each write and its audit row share one transaction;
// helpers that take the acting user live in service.ts. A problem the user can fix is thrown as ActionFailure there (rolls back).

const LIST = "/client-pipeline";
const firstIssue = (error: z.ZodError) => error.issues[0]?.message ?? "Check the form and try again.";
const refresh = (prospectId?: string) => {
  revalidatePath(LIST);
  if (prospectId) revalidatePath(`${LIST}/${prospectId}`);
};

export async function createProspect(input: unknown): Promise<ActionResult<{ prospectId: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.edit");
    const parsed = createProspectSchema.safeParse(input);
    if (!parsed.success) return fail(firstIssue(parsed.error));
    const { firstDeal, ...prospect } = parsed.data;
    const prospectId = await db.transaction(async (tx) => {
      const id = await createProspectIn(tx, actor, prospect);
      if (firstDeal) await createDealIn(tx, actor, { prospectId: id, roleTitle: firstDeal.roleTitle, roleNotes: null, vaHalves: firstDeal.vaCount, expectedStartDate: null, nextFollowUpDate: null, status: firstDeal.status, statusOn: firstDeal.statusOn });
      return id;
    });
    refresh();
    return { ok: true, data: { prospectId } } as const;
  });
}

export async function updateProspect(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.edit");
    const parsed = updateProspectSchema.safeParse(input);
    if (!parsed.success) return fail(firstIssue(parsed.error));
    const { prospectId, ...v } = parsed.data;
    await db.transaction((tx) => updateProspectIn(tx, actor, prospectId, v));
    refresh(prospectId);
    return { ok: true, data: undefined } as const;
  });
}

export async function archiveProspect(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.edit");
    const parsed = archiveProspectSchema.safeParse(input);
    if (!parsed.success) return fail(firstIssue(parsed.error));
    await db.transaction((tx) => archiveProspectIn(tx, actor, parsed.data.prospectId));
    refresh(parsed.data.prospectId);
    return { ok: true, data: undefined } as const;
  });
}

export async function createDeal(input: unknown): Promise<ActionResult<{ dealId: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.edit");
    const parsed = createDealSchema.safeParse(input);
    if (!parsed.success) return fail(firstIssue(parsed.error));
    const { vaCount, ...v } = parsed.data;
    const made = await db.transaction((tx) => createDealIn(tx, actor, { ...v, vaHalves: vaCount }));
    refresh(v.prospectId);
    return { ok: true, data: { dealId: made.dealId } } as const;
  });
}

export async function updateDeal(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.edit");
    const parsed = updateDealSchema.safeParse(input);
    if (!parsed.success) return fail(firstIssue(parsed.error));
    const { dealId, vaCount, ...v } = parsed.data;
    await db.transaction((tx) => updateDealIn(tx, actor, dealId, { ...v, vaHalves: vaCount }));
    refresh();
    revalidatePath(`${LIST}/[id]`, "page");
    return { ok: true, data: undefined } as const;
  });
}

export async function setFollowUp(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.edit");
    const parsed = setFollowUpSchema.safeParse(input);
    if (!parsed.success) return fail(firstIssue(parsed.error));
    await db.transaction((tx) => setFollowUpIn(tx, actor, parsed.data.dealId, parsed.data.nextFollowUpDate));
    refresh();
    revalidatePath(`${LIST}/[id]`, "page");
    return { ok: true, data: undefined } as const;
  });
}

export async function archiveDeal(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.edit");
    const parsed = archiveDealSchema.safeParse(input);
    if (!parsed.success) return fail(firstIssue(parsed.error));
    await db.transaction((tx) => archiveDealIn(tx, actor, parsed.data.dealId));
    refresh();
    revalidatePath(`${LIST}/[id]`, "page");
    return { ok: true, data: undefined } as const;
  });
}

/** Records a new status (the board's drag, the status dialog). Placed can also add people and link or create the real client. */
export async function changeDealStatus(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.edit");
    const parsed = changeStatusSchema.safeParse(input);
    if (!parsed.success) return fail(firstIssue(parsed.error));
    await db.transaction((tx) => changeStatusIn(tx, actor, parsed.data));
    refresh();
    revalidatePath(`${LIST}/[id]`, "page");
    revalidatePath("/people/clients");
    return { ok: true, data: undefined } as const;
  });
}

export async function removePlacement(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.edit");
    const parsed = removePlacementSchema.safeParse(input);
    if (!parsed.success) return fail(firstIssue(parsed.error));
    await db.transaction((tx) => removePlacementIn(tx, actor, parsed.data.placementId));
    refresh();
    revalidatePath(`${LIST}/[id]`, "page");
    return { ok: true, data: undefined } as const;
  });
}

export async function linkProspectClient(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.edit");
    const parsed = linkClientSchema.safeParse(input);
    if (!parsed.success) return fail(firstIssue(parsed.error));
    await db.transaction((tx) => linkClientIn(tx, actor, parsed.data.prospectId, parsed.data.clientId));
    refresh(parsed.data.prospectId);
    return { ok: true, data: undefined } as const;
  });
}

/** A DRAFT opening in Recruiting for a signed deal; HR or a Recruiter publishes it. Returns its id so the page can open it. */
export async function createOpeningFromDeal(input: unknown): Promise<ActionResult<{ openingId: string }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.edit");
    const parsed = createOpeningFromDealSchema.safeParse(input);
    if (!parsed.success) return fail(firstIssue(parsed.error));
    const openingId = await db.transaction((tx) => createOpeningFromDealIn(tx, actor, parsed.data.dealId));
    refresh();
    revalidatePath(`${LIST}/[id]`, "page");
    revalidatePath("/recruiting");
    return { ok: true, data: { openingId } } as const;
  });
}
