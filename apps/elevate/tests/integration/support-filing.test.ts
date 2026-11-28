import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { EXE_BYTES, FakeStorage, PNG_BYTES } from "./fake-storage";
import { makePerson, makeUser, noticesFor, rows, uniq, type Person, type TestUser } from "./support-desk-helpers";

// Filing a Support desk ticket on a real database: encryption, routing, screenshots and limits.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const limit = vi.hoisted(() => ({ fn: vi.fn(async (_name: string, _key: string) => true) }));
vi.mock("@/lib/rate-limit", async (original) => ({ ...(await original<typeof import("@/lib/rate-limit")>()), allowRequest: limit.fn }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.41" }) }));

const { setDocumentStorage } = await import("@/modules/documents/storage");
const actions = await import("@/modules/support/ticket-actions");
const { formatInZone } = await import("@/lib/time");

const fake = new FakeStorage();
const as = (u: TestUser) => {
  current.user = u;
};
const dayAgo = (n: number) => formatInZone(Date.now() - n * 86_400_000, "America/Phoenix", "yyyy-MM-dd");

/** One uploaded screenshot (as the browser does it: a ticket, then the file). */
async function shot(bytes: Uint8Array = PNG_BYTES): Promise<string> {
  const t = await actions.requestTicketUpload({ mime: "image/png", size: bytes.length });
  if (!t.ok) throw new Error(t.error);
  fake.put("support-files", t.data.path, bytes);
  return t.data.id;
}

const device = (extra: Record<string, unknown> = {}) => ({ category: "device", subject: "Headset has no sound", details: "The left side stopped working this morning.", ...extra });
async function file(input: Record<string, unknown>) {
  return actions.createTicket({ ...input, fileIds: input.fileIds ?? [await shot()] });
}
const countFor = async (userId: string) => (await rows<{ n: number }>(sql`select count(*)::int as n from ops.support_tickets where requester_user_id = ${userId}`))[0].n;

let hr: TestUser;
let agent: Person;
let lead: Person;
beforeAll(async () => {
  setDocumentStorage(fake);
  hr = await makeUser("sfhr", ["hr_admin"]);
  agent = await makePerson("sfagent", { agent: true });
  lead = await makePerson("sflead", { roles: ["team_lead", "employee"] });
});

describe("filing a ticket", () => {
  it("saves it encrypted, numbered, with its reply target", async () => {
    const va = await makePerson("sfva", { managerId: lead.employeeId });
    as(va.user);
    const secret = uniq("SECRET");
    const result = await file(device({ subject: `Broken ${secret}`, details: `Details with ${secret} inside.` }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.ref).toMatch(/^HD-\d{4,}$/);
    const [t] = await rows<{ subject_enc: string; body_enc: string; route: string; priority: string; status: string; hours: number; employee_id: string }>(sql`
      select subject_enc, body_enc, route, priority, status, employee_id, extract(epoch from (first_reply_due_at - created_at))::float8 / 3600 as hours
      from ops.support_tickets where id = ${result.data.id}`);
    expect(t.subject_enc).not.toContain(secret);
    expect(t.body_enc).not.toContain(secret);
    expect(t).toMatchObject({ route: "desk", priority: "normal", status: "new", employee_id: va.employeeId });
    expect(t.hours).toBe(24);
    expect(await rows(sql`select 1 from ops.support_ticket_events where ticket_id = ${result.data.id} and kind = 'created'`)).toHaveLength(1);
    expect(await rows(sql`select 1 from ops.support_ticket_files where ticket_id = ${result.data.id} and sha256 is not null`)).toHaveLength(1);
    const audit = await rows(sql`select metadata, before, after from ops.audit_log where action = 'support.ticket_create' and target_id = ${result.data.id}`);
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(secret);
  });

  it("tells the right people for each route, never the person and never any of the text", async () => {
    const va = await makePerson("sfroute", { managerId: lead.employeeId });
    as(va.user);
    const secret = uniq("SECRET");
    const desk = await file(device({ subject: `Desk ${secret}` }));
    const time = await file({ category: "hours", subject: `Hours ${secret}`, details: "My clock stopped in the middle of the shift.", workDate: dayAgo(0) });
    expect(desk.ok && time.ok).toBe(true);
    if (!desk.ok || !time.ok) return;
    const link = (id: string) => `/support-desk/${id}`;
    const linksOf = async (u: TestUser) => (await noticesFor(u.id, "support.new")).map((n) => n.link);
    expect(await linksOf(agent.user)).toContain(link(desk.data.id));
    expect(await linksOf(agent.user)).not.toContain(link(time.data.id));
    expect(await linksOf(lead.user)).toContain(link(time.data.id));
    expect(await linksOf(lead.user)).not.toContain(link(desk.data.id));
    expect(await linksOf(hr)).toEqual(expect.arrayContaining([link(desk.data.id), link(time.data.id)]));
    expect(await linksOf(va.user)).toEqual([]);
    const all = await rows(sql`select title, body from ops.notifications where kind = 'support.new'`);
    expect(JSON.stringify(all)).not.toContain(secret);
  });

  it("asks hours and outages for a day within 31 days and a screenshot", async () => {
    const va = await makePerson("sfrules", { managerId: lead.employeeId });
    as(va.user);
    const hours = { category: "hours", subject: "Missing hours", details: "Yesterday is missing from my week." };
    expect(await file(hours)).toEqual({ ok: false, error: "Choose the day it affected" });
    expect(await file({ ...hours, workDate: dayAgo(-1) })).toEqual({ ok: false, error: "That day is in the future." });
    expect(await file({ ...hours, workDate: dayAgo(32) })).toEqual({ ok: false, error: "Choose a day within the last 31 days." });
    expect(await actions.createTicket({ ...hours, workDate: dayAgo(1), fileIds: [] })).toEqual({ ok: false, error: "Attach a screenshot that shows the problem" });
    expect(await countFor(va.user.id)).toBe(0);
    expect((await file({ ...hours, workDate: dayAgo(31) })).ok).toBe(true);
    expect((await actions.createTicket({ category: "sign_in", subject: "MFA code refused", details: "The code from my phone is refused.", fileIds: [] })).ok).toBe(true);
  });

  // Review Focus 4
  it("saves nothing when a screenshot is someone else's, already used, or not an image", async () => {
    const other = await makePerson("sfother");
    as(other.user);
    const theirs = await shot();
    const va = await makePerson("sffiles");
    as(va.user);
    const used = await shot();
    expect((await actions.createTicket(device({ fileIds: [used] }))).ok).toBe(true);
    const before = await countFor(va.user.id);
    const invalid = { ok: false, error: "One of the screenshots is not valid. Add it again." };
    expect(await actions.createTicket(device({ fileIds: [theirs] }))).toEqual(invalid);
    expect(await actions.createTicket(device({ fileIds: [used] }))).toEqual(invalid);
    const good = await shot();
    expect(await actions.createTicket(device({ fileIds: [good, await shot(EXE_BYTES)] }))).toEqual({ ok: false, error: "A screenshot could not be used. Use a JPG or PNG under 5 MB and add it again." });
    expect(await countFor(va.user.id)).toBe(before);
    expect(await rows(sql`select 1 from ops.support_ticket_files where id = ${good} and ticket_id is null`)).toHaveLength(1);
  });

  // Review Focus 3
  it("takes a My hours ticket from someone with no people record and tells only HR", async () => {
    const solo = await makeUser("sfsolo", ["employee"]);
    as(solo);
    const result = await file({ category: "hours", subject: "No people record", details: "I cannot see the clock at all today.", workDate: dayAgo(0) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const told = await rows<{ user_id: string }>(sql`select user_id from ops.notifications where kind = 'support.new' and link = ${`/support-desk/${result.data.id}`}`);
    const hrIds = (await rows<{ user_id: string }>(sql`select user_id from core.user_roles where role_slug in ('hr_admin','super_admin')`)).map((r) => r.user_id);
    expect(told.length).toBeGreaterThan(0);
    expect(told.every((n) => hrIds.includes(n.user_id))).toBe(true);
  });

  it("allows ten unresolved tickets and six waiting screenshots", async () => {
    const va = await makePerson("sflimit");
    as(va.user);
    const signIn = { category: "sign_in", subject: "Locked out", details: "I am locked out of my account again.", fileIds: [] };
    for (let i = 0; i < 10; i++) expect((await actions.createTicket(signIn)).ok).toBe(true);
    expect(await actions.createTicket(signIn)).toEqual({ ok: false, error: "You already have 10 tickets open. They will be answered soon." });
    for (let i = 0; i < 6; i++) expect((await actions.requestTicketUpload({ mime: "image/png", size: 100 })).ok).toBe(true);
    expect((await actions.requestTicketUpload({ mime: "image/png", size: 100 })).ok).toBe(false);
    expect(await actions.requestTicketUpload({ mime: "image/gif", size: 100 })).toMatchObject({ ok: false });
    expect(await actions.requestTicketUpload({ mime: "image/png", size: 5_000_001 })).toMatchObject({ ok: false });
  });
});

describe("the hourly filing limit", () => {
  it("is not spent on a ticket refused for its day", async () => {
    const person = await makePerson("sflimit", { managerId: lead.employeeId });
    as(person.user);
    const screenshot = await shot();
    limit.fn.mockClear();
    const input = { category: "hours", subject: "Clock stopped", details: "The clock stopped at two in the afternoon.", workDate: dayAgo(-1), fileIds: [screenshot] };
    expect(await actions.createTicket(input)).toEqual({ ok: false, error: "That day is in the future." });
    expect(limit.fn.mock.calls.filter(([name]) => name === "support")).toHaveLength(0);
  });
});
