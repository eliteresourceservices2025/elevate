import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { RoleSlug } from "@/lib/roles";
import { db } from "@/lib/db";

// People and roles for the Support desk's database tests.

export type TestUser = { id: string; email: string; roles: RoleSlug[]; isSupportAgent?: boolean };
export type Person = { user: TestUser; employeeId: string };

let counter = 0;
export const uniq = (p: string) => `${p}${Date.now().toString(36)}${counter++}`;
export const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];

export async function makeUser(label: string, roles: RoleSlug[], opts: { agent?: boolean } = {}): Promise<TestUser> {
  const id = randomUUID();
  const email = `${uniq(label)}@example.com`;
  await db.execute(sql`insert into core.users (id, email, is_support_agent) values (${id}, ${email}, ${opts.agent ?? false})`);
  for (const r of roles) await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${id}, ${r})`);
  return { id, email, roles, isSupportAgent: opts.agent ?? false };
}

export async function makePerson(label: string, opts: { roles?: RoleSlug[]; managerId?: string; agent?: boolean } = {}): Promise<Person> {
  const user = await makeUser(label, opts.roles ?? ["employee"], { agent: opts.agent });
  const [e] = await rows<{ id: string }>(sql`
    insert into core.employees (legal_first_name, legal_last_name, work_email, status, user_id, manager_id)
    values (${label}, ${uniq(label)}, ${user.email}, 'active', ${user.id}, ${opts.managerId ?? null}) returning id`);
  return { user, employeeId: e.id };
}

export const noticesFor = (userId: string, kind: string) => rows<{ title: string; body: string | null; link: string | null }>(sql`select title, body, link from ops.notifications where user_id = ${userId} and kind = ${kind} order by created_at`);
