"use server";

import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { ActionFailure, fail, runAction, type ActionResult } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { users } from "@/modules/core/schema";
import { notify } from "@/modules/notifications/service";
import { supportSettings } from "./schema";
import { readTargets } from "./ticket-service";

// Support desk settings: the first-reply targets, and who works the desk's own queue.

const hours = z.number().int("Use whole hours").min(1, "At least 1 hour").max(720, "At most 720 hours (30 days)");
const targetsSchema = z.object({ low: hours, normal: hours, high: hours, urgent: hours });
const agentSchema = z.object({ email: z.string().trim().toLowerCase().pipe(z.email("Enter an email address")), enabled: z.boolean() });

/** The first-reply targets in calendar hours. Tickets already filed keep their due time. */
export async function setSupportTargets(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "support.manage_settings");
    const parsed = targetsSchema.safeParse(input);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Check the targets.");
    const v = parsed.data;
    await db.transaction(async (tx) => {
      const before = await readTargets(tx);
      const row = { lowHours: v.low, normalHours: v.normal, highHours: v.high, urgentHours: v.urgent, updatedBy: actor.id, updatedAt: new Date() };
      await tx.insert(supportSettings).values({ id: 1, ...row }).onConflictDoUpdate({ target: supportSettings.id, set: row });
      await writeAudit({ actor, action: "support.targets.update", targetType: "support_settings", targetId: "1", before, after: v }, tx);
    });
    revalidatePath("/settings/support");
    return { ok: true, data: undefined };
  });
}

/** A Super Admin adds or removes a support agent by sign-in email. Audited; the person is told in the app. */
export async function setSupportAgent(input: unknown): Promise<ActionResult> {
  const actor = await requireUser();
  return runAction(async () => {
    await authorize(actor, "support.designate_agent");
    const parsed = agentSchema.safeParse(input);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Check the email.");
    const { email, enabled } = parsed.data;
    await db.transaction(async (tx) => {
      const [target] = await tx
        .select({ id: users.id, current: users.isSupportAgent, archivedAt: users.archivedAt, isGuest: users.isGuest })
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`)
        .for("update");
      if (!target || target.archivedAt || target.isGuest) throw new ActionFailure("No active account has that email.");
      if (target.current === enabled) throw new ActionFailure("No change.");
      await tx.update(users).set({ isSupportAgent: enabled }).where(eq(users.id, target.id));
      await writeAudit({ actor, action: "user.support_agent.update", targetType: "user", targetId: target.id, before: { isSupportAgent: target.current }, after: { isSupportAgent: enabled } }, tx);
      await notify(tx, {
        userId: target.id,
        kind: "support.agent",
        title: enabled ? "You are now a support agent in ELEVATE" : "You are no longer a support agent in ELEVATE",
        body: enabled ? "You can read and answer tickets on the Support desk." : undefined,
        link: enabled ? "/support-desk" : "/support",
      });
    });
    revalidatePath("/settings/support");
    return { ok: true, data: undefined };
  });
}
