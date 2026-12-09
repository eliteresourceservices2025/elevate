"use server";

import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { fail, runAction, type ActionResult } from "@/lib/run-action";
import * as service from "./service";
import { saveLimitSchema, saveManualUsageSchema } from "./validators";

// Super Admin only. Limits and typed figures are plain numbers about our own services; the audit row carries the numbers, never a key.

const BAD = "Check the numbers and try again.";

/** Change a free-plan limit or its warning level. */
export async function saveServiceLimit(input: unknown): Promise<ActionResult<undefined>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "usage.manage");
    const parsed = saveLimitSchema.safeParse(input);
    if (!parsed.success) return fail(BAD);
    await service.saveLimit(actor, parsed.data);
    return { ok: true, data: undefined };
  });
}

/** Type in this month's figure from a vendor's dashboard. */
export async function saveManualUsage(input: unknown): Promise<ActionResult<undefined>> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "usage.manage");
    const parsed = saveManualUsageSchema.safeParse(input);
    if (!parsed.success) return fail(BAD);
    await service.saveManualUsage(actor, parsed.data);
    return { ok: true, data: undefined };
  });
}
