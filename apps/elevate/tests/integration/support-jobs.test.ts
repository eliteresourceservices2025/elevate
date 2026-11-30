import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { FakeStorage, PNG_BYTES } from "./fake-storage";
import { makePerson, makeUser, noticesFor, rows, sealed, uniq, type Person, type TestUser } from "./support-desk-helpers";

// The Support desk's scheduled work: overdue notices, closing resolved tickets, and deleting old screenshots.

const { setDocumentStorage } = await import("@/modules/documents/storage");
const jobs = await import("@/modules/support/jobs");
const { db } = await import("@/lib/db");

const fake = new FakeStorage();
const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

let va: Person;
let agent: Person;
let hr: TestUser;
beforeAll(async () => {
  setDocumentStorage(fake);
  va = await makePerson("sjva");
  agent = await makePerson("sjagent", { agent: true });
  hr = await makeUser("sjhr", ["hr_admin"]);
});

async function ticket(opts: { status?: string; due?: string; assignee?: string | null; replied?: boolean; resolvedAt?: string | null; closedAt?: string | null } = {}) {
  const text = sealed();
  const [t] = await rows<{ id: string }>(sql`
    insert into ops.support_tickets (id, requester_user_id, employee_id, category, route, status, subject_enc, body_enc, assignee_user_id, first_reply_due_at, first_replied_at, resolved_at, closed_at)
    values (${text.id}, ${va.user.id}, ${va.employeeId}, 'device', 'desk', ${opts.status ?? "new"}, ${text.subject}, ${text.body}, ${opts.assignee ?? null}, ${opts.due ?? ago(DAY)}::timestamptz,
            ${opts.replied ? ago(DAY) : null}::timestamptz, ${opts.resolvedAt ?? null}::timestamptz, ${opts.closedAt ?? null}::timestamptz)
    returning id`);
  return t.id;
}
const overdueFor = async (userId: string, id: string) => (await noticesFor(userId, "support.overdue")).filter((n) => n.link === `/support-desk/${id}`).length;
const status = async (id: string) => (await rows<{ status: string }>(sql`select status from ops.support_tickets where id = ${id}`))[0].status;

async function shot(ticketId: string | null, createdAt = new Date().toISOString()) {
  const path = `tickets/${va.user.id}/${uniq("f")}.png`;
  await fake.write("support-files", path, PNG_BYTES);
  const [f] = await rows<{ id: string }>(sql`insert into ops.support_ticket_files (ticket_id, uploaded_by, storage_path, mime, created_at) values (${ticketId}, ${va.user.id}, ${path}, 'image/png', ${createdAt}::timestamptz) returning id`);
  return { id: f.id, path };
}

describe("the support sweep", () => {
  it("notices an overdue ticket once, to its handler or else everyone on the route", async () => {
    const unassigned = await ticket();
    const assigned = await ticket({ assignee: agent.user.id });
    const answered = await ticket({ status: "open", replied: true });
    const waiting = await ticket({ status: "waiting_on_requester" });
    const notDue = await ticket({ due: new Date(Date.now() + DAY).toISOString() });

    await jobs.runSupportSweep();
    await jobs.runSupportSweep();

    expect(await overdueFor(agent.user.id, unassigned)).toBe(1);
    expect(await overdueFor(hr.id, unassigned)).toBe(1);
    expect(await overdueFor(agent.user.id, assigned)).toBe(1);
    expect(await overdueFor(hr.id, assigned)).toBe(0);
    for (const id of [answered, waiting, notDue]) expect(await overdueFor(agent.user.id, id)).toBe(0);
    expect(await overdueFor(va.user.id, unassigned)).toBe(0);
  });

  it("closes a ticket seven days after it was resolved, with a history row", async () => {
    const old = await ticket({ status: "resolved", resolvedAt: ago(7 * DAY + 60_000) });
    const recent = await ticket({ status: "resolved", resolvedAt: ago(6 * DAY) });
    await jobs.runSupportSweep();
    expect(await status(old)).toBe("closed");
    expect(await status(recent)).toBe("resolved");
    expect(await rows(sql`select 1 from ops.support_ticket_events where ticket_id = ${old} and kind = 'status' and to_value = 'closed' and actor_user_id is null`)).toHaveLength(1);
  });
});

describe("screenshot clean-up", () => {
  it("deletes screenshots 90 days after close and uploads never sent after a day", async () => {
    const closed = (days: number) => ticket({ status: "closed", resolvedAt: ago(days * DAY), closedAt: ago(days * DAY) });
    const gone = await shot(await closed(91));
    const kept = await shot(await closed(89));
    const orphan = await shot(null, ago(DAY + 60_000));
    const fresh = await shot(null);

    await jobs.purgeSupportFiles();

    const has = (p: string) => fake.objects.has(fake.key("support-files", p));
    expect([has(gone.path), has(kept.path), has(orphan.path), has(fresh.path)]).toEqual([false, true, false, true]);
    expect(await rows(sql`select 1 from ops.support_ticket_files where id = ${gone.id} and purged_at is not null`)).toHaveLength(1);
    expect(await rows(sql`select 1 from ops.support_ticket_files where id = ${orphan.id}`)).toHaveLength(0);
  });
});

describe("clean-up while a ticket is being sent", () => {
  it("keeps a screenshot that is being attached as the clean-up runs", async () => {
    const id = await ticket();
    const waiting = await shot(null, ago(DAY + 60_000));
    let release!: () => void;
    let locked!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    // The person sends the ticket: the screenshot is attached but not committed yet.
    const attach = db.transaction(async (tx) => {
      await tx.execute(sql`update ops.support_ticket_files set ticket_id = ${id} where id = ${waiting.id}`);
      locked();
      await held;
    });
    await isLocked;
    const purge = jobs.purgeSupportFiles();
    await new Promise((resolve) => setTimeout(resolve, 750));
    release();
    await Promise.all([attach, purge]);

    expect(fake.objects.has(fake.key("support-files", waiting.path))).toBe(true);
    expect(await rows(sql`select 1 from ops.support_ticket_files where id = ${waiting.id} and ticket_id = ${id}`)).toHaveLength(1);
  });
});
