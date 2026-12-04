"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { fail, runAction, type ActionResult } from "@/lib/run-action";
import { DEAL_STATUSES } from "../constants";
import { applyPipelineImportIn, discardPipelineImportIn, undoPipelineImportIn } from "./service";

// The spreadsheet import's actions. requireUser() first, authorize("clientpipeline.import"), then Zod; the work and its audit row are
// one transaction in service.ts.

const batch = z.object({ batchId: z.uuid() });
const applySchema = batch.extend({
  fixes: z
    .array(
      z.object({
        line: z.number().int().min(2).max(10_000),
        exclude: z.boolean().default(false),
        vaCount: z.string().trim().max(20).optional(),
        status: z.enum(DEAL_STATUSES).optional(),
        startDate: z.string().trim().max(20).optional(),
      }),
    )
    .max(600)
    .default([]),
});

export async function applyPipelineImport(input: unknown): Promise<ActionResult<Record<string, number>>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.import");
    const parsed = applySchema.safeParse(input);
    if (!parsed.success) return fail("Check the fixes and try again.");
    const result = await applyPipelineImportIn(actor, parsed.data.batchId, parsed.data.fixes);
    revalidatePath("/client-pipeline");
    revalidatePath("/client-pipeline/import");
    return { ok: true, data: result } as const;
  });
}

export async function discardPipelineImport(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.import");
    const parsed = batch.safeParse(input);
    if (!parsed.success) return fail("Check the request and try again.");
    await discardPipelineImportIn(actor, parsed.data.batchId);
    revalidatePath("/client-pipeline/import");
    return { ok: true, data: undefined } as const;
  });
}

export async function undoPipelineImport(input: unknown): Promise<ActionResult<{ deals: number; prospects: number }>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "clientpipeline.import");
    const parsed = batch.safeParse(input);
    if (!parsed.success) return fail("Check the request and try again.");
    const result = await undoPipelineImportIn(actor, parsed.data.batchId);
    revalidatePath("/client-pipeline");
    revalidatePath("/client-pipeline/import");
    return { ok: true, data: result } as const;
  });
}
