import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { RoleSlug } from "@/lib/roles";

// Real-database tests for interviews, system checks and follow-ups in the applicant pool (phase 3).

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.22" }) }));

const { db } = await import("@/lib/db");
const actions = await import("@/modules/talent-pool/actions");
const interviews = await import("@/modules/talent-pool/interview-actions");
const queries = await import("@/modules/talent-pool/interview-queries");

type TestUser = { id: string; email: string; roles: RoleSlug[] };
let counter = 0;
const uniq = (p: string) => `${p}${Date.now().toString(36)}${counter++}`;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
const as = (u: TestUser) => {
  current.user = u;
};
const idOf = (r: { ok: boolean; data?: { id: string }; error?: string }) => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data!.id;
};
const ok = (r: { ok: boolean; error?: string }) => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
};

async function makeUser(label: string, roles: RoleSlug[]): Promise<TestUser> {
  const id = randomUUID();
  const email = `${uniq(label)}@example.com`;
  await db.execute(sql`insert into core.users (id, email) values (${id}, ${email})`);
  for (const r of roles) await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${id}, ${r})`);
  return { id, email, roles };
}

let recruiter: TestUser;
let hr: TestUser;
let lead: TestUser;
beforeAll(async () => {
  recruiter = await makeUser("tpirec", ["recruiter", "employee"]);
  hr = await makeUser("tpihr", ["hr_admin", "employee"]);
  lead = await makeUser("tpilead", ["team_lead", "employee"]);
});

const newApplicant = async () => {
  as(recruiter);
  return idOf(await actions.saveApplicant({ fullName: "Josefa Ramos", email: `${uniq("josefa")}@example.com` }));
};
/** Tomorrow in Arizona (the test users have no clock setting, so their zone is the company's), as YYYY-MM-DD. */
const tomorrowAz = () => formatInTimeZone(new Date(Date.now() + 86_400_000), "America/Phoenix", "yyyy-MM-dd");
const schedule = async (applicantId: string, extra: Record<string, unknown> = {}) => {
  as(recruiter);
  return idOf(await interviews.scheduleEvent({ applicantId, kind: "initial_interview", startsAt: `${tomorrowAz()}T09:30`, minutes: 30, ...extra }));
};
/** A system check scheduled before they stopped being scheduled (HR now marks it passed on the profile): its outcome can still be set. */
const pastCheck = async (applicantId: string, hour = "09:30") => {
  const startsAt = `${tomorrowAz()}T${hour}:00-07:00`;
  const [e] = await rows<{ id: string }>(sql`insert into talent.pool_events (applicant_id, kind, starts_at, minutes, created_by) values (${applicantId}, 'system_check', ${startsAt}::timestamptz, 30, ${recruiter.id}) returning id`);
  as(recruiter);
  return e.id;
};

describe("scheduleEvent and updateEvent", () => {
  it("stores the time typed in the viewer's zone as the right instant, and audits no place or remark", async () => {
    const applicantId = await newApplicant();
    const id = await schedule(applicantId, { location: "https://meet.example.com/secret-room", interviewerUserId: hr.id });
    const [e] = await rows<{ starts_at: string; outcome: string; interviewer_user_id: string; created_by: string }>(sql`select starts_at::text, outcome, interviewer_user_id, created_by from talent.pool_events where id = ${id}`);
    // 09:30 in Arizona (UTC-7, no daylight saving) is 16:30 UTC.
    expect(new Date(e.starts_at).toISOString()).toBe(`${tomorrowAz()}T16:30:00.000Z`);
    expect(e).toMatchObject({ outcome: "scheduled", interviewer_user_id: hr.id, created_by: recruiter.id });
    const [audit] = await rows<{ after: unknown }>(sql`select after from ops.audit_log where action = 'pool.event_create' and target_id = ${id}`);
    expect(JSON.stringify(audit.after)).not.toContain("secret-room");
    expect(audit.after).toMatchObject({ kind: "initial_interview", applicantId });
  });

  it("refuses an interviewer who does not do interviews, and a client on anything but a client interview", async () => {
    const applicantId = await newApplicant();
    as(recruiter);
    expect(await interviews.scheduleEvent({ applicantId, kind: "initial_interview", startsAt: `${tomorrowAz()}T10:00`, minutes: 30, interviewerUserId: lead.id })).toEqual({ ok: false, error: "Choose someone who does interviews." });
    const [client] = await rows<{ id: string }>(sql`insert into core.clients (name) values (${uniq("Clinic ")}) returning id`);
    expect((await interviews.scheduleEvent({ applicantId, kind: "initial_interview", startsAt: `${tomorrowAz()}T10:00`, minutes: 30, clientId: client.id })).ok).toBe(false);
    ok(await interviews.scheduleEvent({ applicantId, kind: "client_interview", startsAt: `${tomorrowAz()}T10:00`, minutes: 45, clientId: client.id }));
    expect(await interviews.scheduleEvent({ applicantId, kind: "client_interview", startsAt: `${tomorrowAz()}T10:00`, minutes: 45, clientId: randomUUID() })).toEqual({ ok: false, error: "That client was not found." });
  });

  it("changes an open one, but a finished one stays as it was", async () => {
    const applicantId = await newApplicant();
    const id = await schedule(applicantId);
    ok(await interviews.updateEvent({ id, applicantId, kind: "initial_interview", startsAt: `${tomorrowAz()}T11:00`, minutes: 60 }));
    const [e] = await rows<{ minutes: number }>(sql`select minutes from talent.pool_events where id = ${id}`);
    expect(e.minutes).toBe(60);
    ok(await interviews.setEventOutcome({ eventId: id, outcome: "pass" }));
    expect(await interviews.updateEvent({ id, applicantId, kind: "initial_interview", startsAt: `${tomorrowAz()}T12:00`, minutes: 30 })).toEqual({ ok: false, error: "This one is finished. Schedule a new one instead." });
  });

  it("a finished outcome stays final: it cannot go back to scheduled or confirmed, but a mistaken result can be corrected", async () => {
    const applicantId = await newApplicant();
    const id = await pastCheck(applicantId);
    ok(await interviews.setEventOutcome({ eventId: id, outcome: "sc_pass" }));
    expect(await interviews.setEventOutcome({ eventId: id, outcome: "scheduled" })).toEqual({ ok: false, error: "This one is finished. Schedule a new one instead." });
    expect(await interviews.setEventOutcome({ eventId: id, outcome: "confirmed" })).toEqual({ ok: false, error: "This one is finished. Schedule a new one instead." });
    ok(await interviews.setEventOutcome({ eventId: id, outcome: "sc_needs_upgrade", remark: "Clicked the wrong result" }));
  });

  it("refuses a time more than a year away", async () => {
    const applicantId = await newApplicant();
    as(recruiter);
    expect(await interviews.scheduleEvent({ applicantId, kind: "initial_interview", startsAt: "2030-01-01T09:00", minutes: 30 })).toEqual({ ok: false, error: "Choose a time within a year of today." });
  });

  it("no longer schedules a system check: HR marks Passed initial interview and system check instead", async () => {
    const applicantId = await newApplicant();
    as(recruiter);
    expect(await interviews.scheduleEvent({ applicantId, kind: "system_check", startsAt: `${tomorrowAz()}T09:30`, minutes: 30 })).toEqual({
      ok: false,
      error: "System checks are not scheduled. On the profile, mark Passed initial interview and system check.",
    });
    const [{ n }] = await rows<{ n: number }>(sql`select count(*)::int as n from talent.pool_events where applicant_id = ${applicantId}`);
    expect(n).toBe(0);
  });
});

describe("setEventOutcome", () => {
  it("keeps every change with its remark, refuses the same outcome again and an outcome of another kind", async () => {
    const applicantId = await newApplicant();
    const id = await pastCheck(applicantId);
    ok(await interviews.setEventOutcome({ eventId: id, outcome: "confirmed", remark: "Will use the office laptop" }));
    ok(await interviews.setEventOutcome({ eventId: id, outcome: "sc_needs_upgrade", remark: "Internet 3 Mbps" }));
    const history = await rows<{ from_outcome: string; to_outcome: string; remark: string; by_user_id: string }>(sql`select from_outcome, to_outcome, remark, by_user_id from talent.pool_event_history where event_id = ${id} order by at, id`);
    expect(history).toEqual([
      { from_outcome: "scheduled", to_outcome: "confirmed", remark: "Will use the office laptop", by_user_id: recruiter.id },
      { from_outcome: "confirmed", to_outcome: "sc_needs_upgrade", remark: "Internet 3 Mbps", by_user_id: recruiter.id },
    ]);
    const [e] = await rows<{ outcome: string; remarks: string }>(sql`select outcome, remarks from talent.pool_events where id = ${id}`);
    expect(e).toEqual({ outcome: "sc_needs_upgrade", remarks: "Internet 3 Mbps" });
    expect(await interviews.setEventOutcome({ eventId: id, outcome: "sc_needs_upgrade" })).toEqual({ ok: false, error: "It already has that outcome." });
    expect(await interviews.setEventOutcome({ eventId: id, outcome: "pass" })).toEqual({ ok: false, error: "That outcome is not for a system check." });
    const audits = await rows<{ before: unknown; after: unknown }>(sql`select before, after from ops.audit_log where action = 'pool.event_outcome' and target_id = ${id}`);
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits)).not.toContain("Mbps");
  });

  it("refuses an unknown event", async () => {
    as(recruiter);
    expect(await interviews.setEventOutcome({ eventId: randomUUID(), outcome: "confirmed" })).toEqual({ ok: false, error: "That interview was not found." });
  });
});

describe("logFollowUp", () => {
  it("records a follow-up now or on a day HR picks, and refuses a later day", async () => {
    const applicantId = await newApplicant();
    as(recruiter);
    ok(await interviews.logFollowUp({ applicantId, about: "vr", channel: "whatsapp", note: "Sent the upload link again" }));
    ok(await interviews.logFollowUp({ applicantId, about: "availability", channel: "call", on: "2026-11-20" }));
    const list = await rows<{ about: string; channel: string; at: string; note: string | null; by_user_id: string }>(sql`select about, channel, at::text, note, by_user_id from talent.pool_follow_ups where applicant_id = ${applicantId} order by at`);
    expect(list).toHaveLength(2);
    expect(new Date(list[0].at).toISOString()).toBe("2026-11-20T12:00:00.000Z");
    expect(list[1]).toMatchObject({ about: "vr", channel: "whatsapp", note: "Sent the upload link again", by_user_id: recruiter.id });
    expect(await interviews.logFollowUp({ applicantId, about: "vr", channel: "email", on: "2099-01-01" })).toEqual({ ok: false, error: "The day cannot be in the future." });
    const [audit] = await rows<{ after: unknown }>(sql`select after from ops.audit_log where action = 'pool.follow_up' and target_id = ${applicantId} order by id limit 1`);
    expect(JSON.stringify(audit.after)).not.toContain("upload link");
  });
});

describe("archived and erased people", () => {
  it("refuses new interviews, outcomes and follow-ups for someone archived", async () => {
    const applicantId = await newApplicant();
    const id = await schedule(applicantId);
    ok(await actions.archiveApplicant({ applicantId }));
    expect(await interviews.scheduleEvent({ applicantId, kind: "initial_interview", startsAt: `${tomorrowAz()}T09:30`, minutes: 30 })).toEqual({ ok: false, error: "Restore them first." });
    expect(await interviews.setEventOutcome({ eventId: id, outcome: "confirmed" })).toEqual({ ok: false, error: "Restore them first." });
    expect(await interviews.logFollowUp({ applicantId, about: "vr", channel: "call" })).toEqual({ ok: false, error: "Restore them first." });
  });

  it("erase blanks every remark, place and note, and they leave the schedule", async () => {
    const applicantId = await newApplicant();
    const id = await schedule(applicantId, { location: "Room 4" });
    ok(await interviews.setEventOutcome({ eventId: id, outcome: "confirmed", remark: "Bringing a headset" }));
    ok(await interviews.logFollowUp({ applicantId, about: "documents", channel: "email", note: "Asked for an NBI clearance" }));
    as(hr);
    ok(await actions.eraseApplicant({ applicantId, confirm: "ERASE" }));
    const [e] = await rows<{ remarks: string | null; location: string | null }>(sql`select remarks, location from talent.pool_events where id = ${id}`);
    expect(e).toEqual({ remarks: null, location: null });
    const [h] = await rows<{ n: number }>(sql`select count(*)::int as n from talent.pool_event_history where applicant_id = ${applicantId} and remark is not null`);
    const [f] = await rows<{ n: number }>(sql`select count(*)::int as n from talent.pool_follow_ups where applicant_id = ${applicantId} and note is not null`);
    expect([h.n, f.n]).toEqual([0, 0]);
    as(recruiter);
    const day = await queries.listInterviewDay({ day: tomorrowAz(), kind: null });
    expect(day.events.map((x) => x.id)).not.toContain(id);
  });
});

describe("reads", () => {
  it("the day schedule follows the viewer's zone: 23:30 in Arizona is on that Arizona day", async () => {
    const applicantId = await newApplicant();
    const late = await schedule(applicantId, { startsAt: `${tomorrowAz()}T23:30`, kind: "initial_interview" });
    const day = await queries.listInterviewDay({ day: tomorrowAz(), kind: null });
    const mine = day.events.find((x) => x.id === late);
    expect(mine).toMatchObject({ kind: "initial_interview", applicantId, fullName: "Josefa Ramos", outcome: "scheduled" });
    expect(day.viewerZone).toBe("America/Phoenix");
    const onlyChecks = await queries.listInterviewDay({ day: tomorrowAz(), kind: "system_check" });
    expect(onlyChecks.events.map((x) => x.id)).not.toContain(late);
  });

  it("the pool list shows who passed the initial interview and system check (ever reached Active pool) and the follow-ups, filters by it and sorts by last follow-up", async () => {
    const { listPoolApplicants } = await import("@/modules/talent-pool/queries");
    const { parsePoolFilters } = await import("@/modules/talent-pool/filters");
    const name = uniq("Scfilter ");
    as(recruiter);
    const moved = idOf(await actions.saveApplicant({ fullName: name, email: `${uniq("sc1")}@example.com` }));
    const never = idOf(await actions.saveApplicant({ fullName: name, email: `${uniq("sc2")}@example.com` }));
    const direct = idOf(await actions.saveApplicant({ fullName: name, email: `${uniq("sc3")}@example.com`, status: "active_pool" }));
    // Passed, then hired: they stay "passed".
    ok(await actions.setApplicantStatus({ applicantId: moved, status: "active_pool", note: "Passed both" }));
    ok(await actions.setApplicantStatus({ applicantId: moved, status: "hired" }));
    ok(await interviews.logFollowUp({ applicantId: moved, about: "system_check", channel: "email", on: "2026-11-02" }));
    ok(await interviews.logFollowUp({ applicantId: moved, about: "vr", channel: "call", on: "2026-11-09" }));

    const all = await listPoolApplicants(parsePoolFilters({ q: name, sort: "followup" }), { page: 1, pageSize: 50 });
    // Nobody followed up yet comes first: they are the ones to chase.
    expect(all.rows.map((r) => r.id).at(-1)).toBe(moved);
    const byId = new Map(all.rows.map((r) => [r.id, r]));
    expect(byId.get(moved)).toMatchObject({ passedChecks: true, followUpCount: 2 });
    expect(byId.get(moved)?.lastFollowUpAt?.toISOString()).toBe("2026-11-09T12:00:00.000Z");
    expect(byId.get(direct)).toMatchObject({ passedChecks: true, followUpCount: 0 });
    expect(byId.get(never)).toMatchObject({ passedChecks: false, followUpCount: 0, lastFollowUpAt: null });
    const ids = async (sc: string) => (await listPoolApplicants(parsePoolFilters({ q: name, sc }), { page: 1, pageSize: 50 })).rows.map((r) => r.id).sort();
    expect(await ids("pass")).toEqual([moved, direct].sort());
    expect(await ids("none")).toEqual([never]);
  });

  it("a day that does not exist in the address falls back to today instead of failing", async () => {
    as(recruiter);
    const r = await queries.listInterviewDay({ day: "2026-13-40", kind: null });
    expect(r.day).toBe(r.today);
  });

  it("the profile lists events with their history and the follow-ups, newest first", async () => {
    const applicantId = await newApplicant();
    const id = await schedule(applicantId);
    ok(await interviews.setEventOutcome({ eventId: id, outcome: "confirmed", remark: "Confirmed by text" }));
    ok(await interviews.logFollowUp({ applicantId, about: "system_check", channel: "sms" }));
    const r = await queries.listApplicantInterviews(applicantId);
    expect(r).not.toBeNull();
    expect(r!.events).toHaveLength(1);
    expect(r!.events[0]).toMatchObject({ id, outcome: "confirmed", remarks: "Confirmed by text" });
    expect(r!.events[0].history.map((h) => h.toOutcome)).toEqual(["confirmed"]);
    expect(r!.followUps).toHaveLength(1);
    expect(r!.canInterview).toBe(true);
    expect(r!.interviewers.some((i) => i.id === hr.id)).toBe(true);
    expect(r!.interviewers.some((i) => i.id === lead.id)).toBe(false);
  });
});
