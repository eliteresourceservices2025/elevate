import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { authorize, can } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { users } from "@/modules/core/schema";
import type { Priority } from "./rules";
import { namesOf, readTargets } from "./ticket-service";

export type SupportSettingsView = { targets: Record<Priority, number>; agents: { userId: string; name: string; email: string }[]; canDesignate: boolean };

export async function getSupportSettings(): Promise<SupportSettingsView> {
  const user = await requireUser();
  await authorize(user, "support.manage_settings");
  const picked = await db.select({ id: users.id, email: users.email }).from(users).where(and(eq(users.isSupportAgent, true), isNull(users.archivedAt))).orderBy(asc(users.email));
  const names = await namesOf(db, picked.map((p) => p.id));
  return {
    targets: await readTargets(db),
    agents: picked.map((p) => ({ userId: p.id, name: names.get(p.id) ?? p.email, email: p.email })),
    canDesignate: can(user, "support.designate_agent"),
  };
}
