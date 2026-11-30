import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

// The Support desk's tables on a real database: what the database itself refuses, whatever the code does.

const { db } = await import("@/lib/db");
const { sealed } = await import("./support-desk-helpers");

const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
const fails = async (q: ReturnType<typeof sql>) => {
  try {
    await db.execute(q);
  } catch (error) {
    const e = error as { message: string; cause?: { message?: string } };
    return `${e.message} ${e.cause?.message ?? ""}`;
  }
  return null;
};

async function rawTicket(userId: string) {
  const text = sealed();
  const [t] = await rows<{ id: string; number: number }>(sql`
    insert into ops.support_tickets (id, requester_user_id, category, route, priority, status, subject_enc, body_enc, first_reply_due_at)
    values (${text.id}, ${userId}, 'device', 'desk', 'normal', 'new', ${text.subject}, ${text.body}, now() + interval '1 day') returning id, number`);
  return t;
}

describe("support ticket tables", () => {
  let userId: string;
  beforeAll(async () => {
    userId = randomUUID();
    await db.execute(sql`insert into core.users (id, email) values (${userId}, ${`st-${userId}@example.com`})`);
  });

  it("numbers tickets from 1001", async () => {
    const a = await rawTicket(userId);
    const b = await rawTicket(userId);
    expect(a.number).toBeGreaterThanOrEqual(1001);
    expect(b.number).toBeGreaterThan(a.number);
  });

  it("refuses deleting a ticket or rewriting what the person sent", async () => {
    const t = await rawTicket(userId);
    expect(await fails(sql`delete from ops.support_tickets where id = ${t.id}`)).toContain("cannot be deleted");
    for (const change of [sql`body_enc = 'z'`, sql`subject_enc = 'z'`, sql`created_at = now() - interval '1 day'`]) {
      expect(await fails(sql`update ops.support_tickets set ${change} where id = ${t.id}`)).toContain("cannot be rewritten");
    }
    expect(await fails(sql`update ops.support_tickets set priority = 'high' where id = ${t.id}`)).toBeNull();
  });

  it("keeps messages and history append-only", async () => {
    const t = await rawTicket(userId);
    await db.execute(sql`insert into ops.support_ticket_messages (ticket_id, author_user_id, kind, body_enc) values (${t.id}, ${userId}, 'reply', 'm')`);
    await db.execute(sql`insert into ops.support_ticket_events (ticket_id, actor_user_id, kind) values (${t.id}, ${userId}, 'created')`);
    for (const q of [
      sql`update ops.support_ticket_messages set body_enc = 'n' where ticket_id = ${t.id}`,
      sql`delete from ops.support_ticket_messages where ticket_id = ${t.id}`,
      sql`update ops.support_ticket_events set kind = 'status' where ticket_id = ${t.id}`,
      sql`delete from ops.support_ticket_events where ticket_id = ${t.id}`,
    ]) expect(await fails(q)).not.toBeNull();
  });

  it("keeps the status and its times consistent", async () => {
    const t = await rawTicket(userId);
    expect(await fails(sql`update ops.support_tickets set status = 'resolved' where id = ${t.id}`)).toContain("support_tickets_resolved_chk");
    expect(await fails(sql`update ops.support_tickets set status = 'resolved', resolved_at = now() where id = ${t.id}`)).toBeNull();
    expect(await fails(sql`update ops.support_tickets set status = 'closed' where id = ${t.id}`)).toContain("support_tickets_closed_chk");
    expect(await fails(sql`update ops.support_tickets set status = 'closed', closed_at = now() where id = ${t.id}`)).toBeNull();
    expect(await fails(sql`update ops.support_tickets set category = 'billing' where id = ${t.id}`)).toContain("support_tickets_category_chk");
  });

  it("has one settings row with sensible targets", async () => {
    expect(await fails(sql`insert into ops.support_settings (id) values (2)`)).toContain("support_settings_single_chk");
    expect(await fails(sql`insert into ops.support_settings (id, urgent_hours) values (1, 0) on conflict (id) do update set urgent_hours = 0`)).toContain("support_settings_hours_chk");
  });
});
