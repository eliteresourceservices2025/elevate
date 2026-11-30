import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { makePerson, makeUser, rows, uniq, type Person, type TestUser } from "./support-desk-helpers";

// Copying the open items of the two old inboxes into Support desk tickets.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { db } = await import("@/lib/db");
const { fieldCrypto } = await import("@/lib/crypto");
const { carryOverOldInboxes } = await import("@/modules/support/carry-over");
const queries = await import("@/modules/support/ticket-queries");

const CREATED = "2026-01-05T08:00:00.000Z";
const as = (u: TestUser) => {
  current.user = u;
};
let va: Person;
let hr: TestUser;
const support = new Map<string, string>();
const issues = new Map<string, string>();
let answered: string;
let closedOne: string;
let shotId: string;

async function oldSupport(topic: string, status = "open", subject = `Old ${topic}`) {
  const [s] = await rows<{ id: string }>(sql`
    insert into ops.support_requests (user_id, email, topic, subject, message, page, status, created_at, closed_at)
    values (${va.user.id}, ${va.user.email}, ${topic}, ${subject}, 'The old message.', '/attendance', ${status}, ${CREATED}, ${status === "closed" ? CREATED : null}) returning id`);
  return s.id;
}
async function oldIssue(kind: string) {
  const [r] = await rows<{ id: string }>(sql`
    insert into time.tech_issue_reports (employee_id, reported_by, kind, happened_at, details, created_at)
    values (${va.employeeId}, ${va.user.id}, ${kind}, '2026-01-05T06:00:00Z', ${`Old ${kind} details`}, ${CREATED}) returning id`);
  return r.id;
}
async function oldMessage(type: string, reportId: string, author: string, kind: "reporter" | "handler", body: string, at: string) {
  const id = randomUUID();
  await db.execute(sql`
    insert into ops.report_messages (id, report_type, report_id, author_user_id, author_kind, body_enc, created_at)
    values (${id}, ${type}, ${reportId}, ${author}, ${kind}, ${fieldCrypto().encrypt(body, `report_message:${reportId}:${id}`)}, ${at})`);
}
const carried = (legacyId: string) =>
  rows<{ id: string; category: string; status: string; route: string; created_at: Date; first_replied_at: Date | null; first_reply_due_at: Date; work_date: string | null }>(sql`
    select id, category, status, route, created_at, first_replied_at, first_reply_due_at, work_date::text from ops.support_tickets where legacy_id = ${legacyId}`);
const total = async () => (await rows<{ n: number }>(sql`select count(*)::int as n from ops.support_tickets`))[0].n;

beforeAll(async () => {
  va = await makePerson(uniq("cova"));
  hr = await makeUser("cohr", ["hr_admin"]);
  for (const topic of ["sign_in", "time_clock", "jibble", "data", "other"]) support.set(topic, await oldSupport(topic));
  for (const kind of ["clock", "jibble", "internet_power", "device", "other"]) issues.set(kind, await oldIssue(kind));
  answered = await oldSupport("other", "open", "Already answered");
  await oldMessage("support", answered, hr.id, "handler", "We are on it.", "2026-01-05T09:00:00.000Z");
  await oldMessage("support", answered, va.user.id, "reporter", "Thank you.", "2026-01-05T09:30:00.000Z");
  closedOne = await oldSupport("other", "closed");
  const [ev] = await rows<{ id: string }>(sql`
    insert into time.correction_evidence (employee_id, issue_id, uploaded_by, storage_path, mime, size_bytes)
    values (${va.employeeId}, ${issues.get("device")!}, ${va.user.id}, ${`time-evidence/${va.employeeId}/${randomUUID()}.png`}, 'image/png', 10) returning id`);
  shotId = ev.id;
});

describe("carrying over the old inboxes", () => {
  it("counts without writing anything on a dry run", async () => {
    const before = await total();
    const result = await carryOverOldInboxes({ apply: false });
    expect(result.support).toBeGreaterThanOrEqual(6);
    expect(result.techIssues).toBeGreaterThanOrEqual(5);
    expect(await total()).toBe(before);
  });

  it("copies only open items, with the agreed categories, times and screenshots", async () => {
    const result = await carryOverOldInboxes({ apply: true });
    expect(result.messages).toBeGreaterThanOrEqual(2);
    expect(result.files).toBeGreaterThanOrEqual(1);
    expect(await carried(closedOne)).toEqual([]);
    const category = async (id: string) => (await carried(id))[0]?.category;
    for (const [topic, expected] of [["sign_in", "sign_in"], ["time_clock", "hours"], ["jibble", "tracker_app"], ["data", "other"], ["other", "other"]]) expect(await category(support.get(topic)!), topic).toBe(expected);
    for (const [kind, expected] of [["clock", "hours"], ["jibble", "tracker_app"], ["internet_power", "internet_power"], ["device", "device"], ["other", "other"]]) expect(await category(issues.get(kind)!), kind).toBe(expected);

    const [clock] = await carried(issues.get("clock")!);
    expect(new Date(clock.created_at).toISOString()).toBe(CREATED);
    expect(clock).toMatchObject({ route: "lead", status: "new", work_date: "2026-01-04" });
    expect((await carried(issues.get("device")!))[0].work_date).toBeNull();
    const [device] = await carried(issues.get("device")!);
    expect(await rows(sql`select 1 from ops.support_ticket_files where ticket_id = ${device.id} and bucket = 'employee-docs'`)).toHaveLength(1);
    expect(shotId).toBeTruthy();
  });

  // Review Focus 5
  it("keeps the conversation, and never makes an answered or old item instantly overdue", async () => {
    const [t] = await carried(answered);
    expect(t.status).toBe("open");
    expect(new Date(t.first_replied_at!).toISOString()).toBe("2026-01-05T09:00:00.000Z");
    as(va.user);
    const thread = await queries.getTicket(t.id);
    expect(thread.subject).toBe("Already answered");
    expect(thread.details).toContain("The old message.");
    expect(thread.messages.map((m) => [m.body, m.fromRequester])).toEqual([["We are on it.", false], ["Thank you.", true]]);
    const [fresh] = await carried(support.get("sign_in")!);
    expect(new Date(fresh.first_reply_due_at).getTime()).toBeGreaterThan(Date.now());
  });

  it("copies nothing twice", async () => {
    const before = await total();
    const again = await carryOverOldInboxes({ apply: true });
    expect(again).toMatchObject({ support: 0, techIssues: 0, messages: 0, files: 0 });
    expect(again.skipped).toBeGreaterThanOrEqual(11);
    expect(await total()).toBe(before);
    const audit = await rows(sql`select metadata from ops.audit_log where action = 'support.carry_over'`);
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toContain("old message");
  });
});
