import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoleSlug } from "@/lib/roles";

// Real-database tests for the Jibble link (Phase 2.4) against a fake Jibble client: when calls are queued (and when not),
// order and retries, matching people by email, the nightly comparison, and who may manage it.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.10" }) }));

const { db } = await import("@/lib/db");
const { formatInZone } = await import("@/lib/time");
const attendance = await import("@/modules/attendance/actions");
const attendanceJobs = await import("@/modules/attendance/jobs");
const attendanceQueries = await import("@/modules/attendance/queries");
const actions = await import("@/modules/jibble/actions");
const queries = await import("@/modules/jibble/queries");
const jobs = await import("@/modules/jibble/jobs");
const sourceActions = await import("@/modules/jibble/clock-source-actions");
const watch = await import("@/modules/jibble/retired-watch");
const { setJibbleClient } = await import("@/modules/jibble/client");
const { JibbleError } = await import("@/modules/jibble/http-client");
type JibbleClient = import("@/modules/jibble/http-client").JibbleClient;
type JibblePerson = import("@/modules/jibble/http-client").JibblePerson;
type JibbleDay = import("@/modules/jibble/http-client").JibbleDay;
type JibbleEntryEvidence = import("@/modules/jibble/http-client").JibbleEntryEvidence;

type TestUser = { id: string; email: string; roles: RoleSlug[] };
const NO_ACCESS = "You do not have access to do that.";
let counter = 0;
const uniq = (p: string) => `${p}${Date.now().toString(36)}${counter++}`;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
const notes = (userId: string, kind: string) => rows(sql`select 1 from ops.notifications where user_id = ${userId} and kind = ${kind}`);
const as = (u: TestUser) => {
  current.user = u;
};
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const iso = (agoMs: number) => new Date(Date.now() - agoMs).toISOString();

class FakeJibble implements JibbleClient {
  calls: { personId: string; action: string; options?: { breakMinutes?: number | null; previousEntryId?: string | null; requestId?: string } }[] = [];
  breaks: { id: string; name: string; durationMinutes: number | null }[] = [];
  people: JibblePerson[] = [];
  tracked: JibbleDay[] = [];
  /** Where each Jibble person is right now, for the state checks (null = no entry). A person not listed has no entry. */
  states = new Map<string, "in" | "break" | "out" | null>();
  evidence = new Map<string, JibbleEntryEvidence>();
  /** Make the state lookup fail. */
  stateFails = false;
  /** Return an error to make a call fail. */
  fail: (personId: string, action: string) => InstanceType<typeof JibbleError> | null = () => null;
  async listPeople() {
    return this.people;
  }
  async listBreaks() {
    return this.breaks;
  }
  async latestState(personId: string) {
    if (this.stateFails) throw new JibbleError(503, "request refused");
    return this.states.get(personId) ?? null;
  }
  async entryEvidence(personId: string, entryId: string) {
    const evidence = this.evidence.get(entryId);
    return evidence?.personId === personId ? evidence : null;
  }
  async clock(personId: string, action: string, options?: { breakMinutes?: number | null; previousEntryId?: string | null; requestId?: string }) {
    const f = this.fail(personId, action);
    if (f) throw f;
    this.calls.push({ personId, action, options });
    return { entryId: `entry-${this.calls.length}` };
  }
  async dailyTracked() {
    return this.tracked;
  }
}
const fake = new FakeJibble();

async function makeUser(label: string, roles: RoleSlug[]): Promise<TestUser> {
  const id = randomUUID();
  const email = `${uniq(label)}@example.com`;
  await db.execute(sql`insert into core.users (id, email) values (${id}, ${email})`);
  for (const r of roles) await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${id}, ${r})`);
  return { id, email, roles };
}
async function makeTeam() {
  const [d] = await rows<{ id: string }>(sql`insert into core.departments (name) values (${uniq("Dept ")}) returning id`);
  const [t] = await rows<{ id: string }>(sql`insert into core.teams (department_id, name) values (${d.id}, ${uniq("Team ")}) returning id`);
  return t.id;
}
async function person(label: string, opts: { teamId?: string; mapped?: boolean } = {}) {
  const user = await makeUser(label, ["employee"]);
  const [e] = await rows<{ id: string }>(sql`
    insert into core.employees (legal_first_name, legal_last_name, work_email, status, user_id, team_id)
    values (${label}, ${uniq(label)}, ${user.email}, 'active', ${user.id}, ${opts.teamId ?? null}) returning id`);
  const jibbleId = randomUUID();
  mapped.set(e.id, jibbleId);
  if (opts.mapped !== false) await db.execute(sql`insert into time.jibble_people (employee_id, jibble_person_id, matched_by) values (${e.id}, ${jibbleId}, 'manual')`);
  return { user, employeeId: e.id, jibbleId };
}
async function withMonitoring<T>(fn: () => Promise<T>): Promise<T> {
  const [p] = await rows<{ id: string }>(sql`select id from docs.policies where kind = 'monitoring'`);
  await db.execute(sql`update docs.policies set archived_at = null where id = ${p.id}`);
  await db.execute(sql`
    insert into docs.policy_versions (policy_id, version, body, status, requires_ack, published_by, published_at)
    select ${p.id}, coalesce(max(version), 0) + 1, 'Test monitoring policy', 'published', true, ${randomUUID()}, now() from docs.policy_versions where policy_id = ${p.id}`);
  try {
    return await fn();
  } finally {
    await db.execute(sql`update docs.policies set archived_at = now() where id = ${p.id}`);
  }
}
const fayJibbleId = (employeeId: string) => mapped.get(employeeId)!;
const mapped = new Map<string, string>();
const logOf = (employeeId: string) => rows<{ action: string; status: string; attempts: number; last_error: string | null }>(sql`select action, status, attempts, last_error from time.jibble_link_log where employee_id = ${employeeId} order by created_at, action`);
const turnOn = (hr: TestUser, teamId: string, on = true) => {
  as(hr);
  return attendance.saveClockRules({ teamId, allowedCidrs: [], selfieRequired: false, idleMinutes: 30, graceMinutes: 60, jibbleMirror: on });
};

let hr: TestUser;
beforeAll(async () => {
  hr = await makeUser("hr", ["hr_admin", "employee"]);
  await rows(sql`insert into core.employees (legal_first_name, legal_last_name, work_email, status, user_id) values ('Hana', ${uniq("Hr")}, ${hr.email}, 'active', ${hr.id})`);
});
beforeEach(() => {
  process.env.ELEVATE_ENV = "production"; // the safety lock lets the fake send
  delete process.env.JIBBLE_TEST_PERSON_IDS;
  fake.states = new Map();
  fake.evidence = new Map();
  fake.stateFails = false;
  fake.calls = [];
  fake.breaks = [];
  fake.people = [];
  fake.tracked = [];
  fake.fail = () => null;
  setJibbleClient(fake);
  delete process.env.JIBBLE_MIRROR_ENABLED;
  delete process.env.JIBBLE_BREAK_MODE;
  delete process.env.JIBBLE_COORDINATION_ENABLED;
  delete process.env.JIBBLE_SELF_TEST_EMAILS;
});
afterAll(() => {
  delete process.env.ELEVATE_ENV;
  setJibbleClient(undefined);
});

describe("when a clock click is queued for Jibble", () => {
  it("queues In and Out for a mapped person on a team that uses Jibble, once monitoring is published", async () => {
    await withMonitoring(async () => {
      const team = await makeTeam();
      expect((await turnOn(hr, team)).ok).toBe(true);
      const ana = await person("Ana", { teamId: team });
      as(ana.user);
      expect((await attendance.clockIn({})).ok).toBe(true);
      expect((await attendance.clockOut()).ok).toBe(true);
      expect((await logOf(ana.employeeId)).map((l) => `${l.action}:${l.status}`).sort()).toEqual(["In:queued", "Out:queued"]);
      expect(fake.calls).toHaveLength(0); // queued only: sending happens in the job, never in the click
    });
  });

  it("queues nothing when the link is not configured, monitoring is not published, the team is off, or ELEVATE is in fallback mode", async () => {
    const team = await makeTeam();
    const off = await person("Off", { teamId: team });
    const none = await person("None");
    await withMonitoring(async () => {
      expect((await turnOn(hr, team)).ok).toBe(true);
      // team off
      const other = await makeTeam();
      const p = await person("TeamOff", { teamId: other });
      as(p.user);
      await attendance.clockIn({});
      expect(await logOf(p.employeeId)).toHaveLength(0);
      // no team at all
      as(none.user);
      await attendance.clockIn({});
      expect(await logOf(none.employeeId)).toHaveLength(0);
      // fallback mode
      process.env.JIBBLE_MIRROR_ENABLED = "false";
      as(off.user);
      await attendance.clockIn({});
      expect(await logOf(off.employeeId)).toHaveLength(0);
      await attendance.clockOut();
      delete process.env.JIBBLE_MIRROR_ENABLED;
      // not configured
      setJibbleClient(null);
      await attendance.clockIn({});
      expect(await logOf(off.employeeId)).toHaveLength(0);
      setJibbleClient(fake);
      await attendance.clockOut();
    });
    // monitoring policy not published (outside withMonitoring)
    const late = await person("NoPolicy", { teamId: team });
    as(late.user);
    await attendance.clockIn({});
    expect(await logOf(late.employeeId)).toHaveLength(0);
  });

  it("mirrors a person listed for a self-test without the policy or the team switch, and nobody else", async () => {
    const owner = await person("SelfTest");
    const other = await person("NotListed");
    process.env.JIBBLE_SELF_TEST_EMAILS = owner.user.email.toUpperCase();
    try {
      // no monitoring policy is published here, and neither person is on a team that uses Jibble
      as(owner.user);
      expect((await attendance.clockIn({})).ok).toBe(true);
      expect((await attendance.clockOut()).ok).toBe(true);
      expect((await logOf(owner.employeeId)).map((l) => `${l.action}:${l.status}`).sort()).toEqual(["In:queued", "Out:queued"]);

      as(other.user);
      expect((await attendance.clockIn({})).ok).toBe(true);
      expect((await attendance.clockOut()).ok).toBe(true);
      expect(await logOf(other.employeeId)).toHaveLength(0);

      // the setting is only read: it is off again as soon as it is removed
      delete process.env.JIBBLE_SELF_TEST_EMAILS;
      as(owner.user);
      await attendance.clockIn({});
      await attendance.clockOut();
      expect(await logOf(owner.employeeId)).toHaveLength(2);
    } finally {
      delete process.env.JIBBLE_SELF_TEST_EMAILS;
    }
  });

  it("refuses to turn the switch on until the monitoring policy is published", async () => {
    const team = await makeTeam();
    expect(await turnOn(hr, team)).toEqual({ ok: false, error: "Publish the monitoring policy before turning on Jibble screenshots." });
    expect((await turnOn(hr, team, false)).ok).toBe(true);
  });

  it("records a skipped row (and sends nothing) for a person with no Jibble match", async () => {
    await withMonitoring(async () => {
      const team = await makeTeam();
      await turnOn(hr, team);
      const lost = await person("Unmatched", { teamId: team, mapped: false });
      as(lost.user);
      await attendance.clockIn({});
      expect(await logOf(lost.employeeId)).toEqual([expect.objectContaining({ action: "In", status: "skipped", last_error: "no Jibble person matched" })]);
      await jobs.processMirrorQueue();
      expect(await logOf(lost.employeeId)).toEqual([expect.objectContaining({ action: "In", status: "skipped" })]); // still skipped, never sent
      expect(fake.calls.every((c) => c.personId !== lost.jibbleId)).toBe(true);
    });
  });

  it("uses Jibble's own breaks by default, can clock out and in for a break instead, sends only the Out when clocking out on a break, or sends no breaks", async () => {
    await withMonitoring(async () => {
      const team = await makeTeam();
      process.env.JIBBLE_BREAK_MODE = "clock";
      await turnOn(hr, team);
      const bea = await person("Bea", { teamId: team });
      as(bea.user);
      await attendance.clockIn({});
      await attendance.startBreak({ breakMinutes: 15 });
      await attendance.endBreak();
      await attendance.startBreak({ breakMinutes: 15 });
      await attendance.clockOut(); // ends the break and the shift together
      const actionsInOrder = (await rows<{ action: string }>(sql`select action from time.jibble_link_log where employee_id = ${bea.employeeId} order by created_at`)).map((r) => r.action);
      expect(actionsInOrder).toEqual(["In", "Out", "In", "Out", "Out"]); // in, break out, break in, break out, then the shift ends

      process.env.JIBBLE_BREAK_MODE = "off";
      const cy = await person("Cy", { teamId: team });
      as(cy.user);
      await attendance.clockIn({});
      await attendance.startBreak({ breakMinutes: 15 });
      await attendance.endBreak();
      expect((await logOf(cy.employeeId)).map((l) => l.action)).toEqual(["In"]);

      delete process.env.JIBBLE_BREAK_MODE; // the default is Jibble's own breaks
      const di = await person("Di", { teamId: team });
      as(di.user);
      await attendance.clockIn({});
      await attendance.startBreak({ breakMinutes: 15 });
      await attendance.endBreak();
      expect((await rows<{ action: string }>(sql`select action from time.jibble_link_log where employee_id = ${di.employeeId} order by created_at`)).map((r) => r.action)).toEqual(["In", "StartBreak", "EndBreak"]);
    });
  });

  it("sends the break length when a break starts, and points the break end at the entry that started it", async () => {
    await withMonitoring(async () => {
      const team = await makeTeam();
      await turnOn(hr, team);
      const fay = await person("Fay", { teamId: team });
      as(fay.user);
      await attendance.clockIn({});
      await attendance.startBreak({ breakMinutes: 30 });
      await attendance.endBreak();
      await attendance.startBreak({ breakMinutes: 15 });
      await attendance.endBreak();
      await jobs.processMirrorQueue();
      const mine = fake.calls.filter((c) => c.personId === fayJibbleId(fay.employeeId));
      expect(mine.map((c) => c.action)).toEqual(["In", "StartBreak", "EndBreak", "StartBreak", "EndBreak"]);
      expect(mine[1].options).toEqual({ breakMinutes: 30 });
      expect(mine[3].options).toEqual({ breakMinutes: 15 });
      // Each break end points at the entry its own break start returned (entry ids come from the fake in call order)
      expect(mine[2].options?.previousEntryId).toMatch(/^entry-/);
      expect(mine[4].options?.previousEntryId).toMatch(/^entry-/);
      expect(mine[2].options?.previousEntryId).not.toBe(mine[4].options?.previousEntryId);
    });
  });

  it("never blocks the clock when Jibble is down: the click succeeds and the call waits in the queue", async () => {
    await withMonitoring(async () => {
      const team = await makeTeam();
      await turnOn(hr, team);
      const eli = await person("Eli", { teamId: team });
      fake.fail = () => new JibbleError(503, "request refused");
      as(eli.user);
      expect((await attendance.clockIn({})).ok).toBe(true);
      await jobs.processMirrorQueue();
      expect(await logOf(eli.employeeId)).toEqual([expect.objectContaining({ action: "In", status: "queued", attempts: 1 })]);
      expect((await attendanceQueries.getClockStatus())?.state).toBe("working");
    });
  });
});

describe("sending to Jibble", () => {
  it("serializes simultaneous guarded senders for the same person", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const team = await makeTeam();
    await db.execute(sql`insert into time.clock_rules (team_id, jibble_mirror) values (${team}, true)`);
    const p = await person("GuardedSend", { teamId: team });
    process.env.JIBBLE_SELF_TEST_EMAILS = p.user.email;
    await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'clock_in', now() - interval '30 minutes')`);
    await db.execute(sql`insert into time.jibble_link_log (employee_id, action, status) values (${p.employeeId}, 'In', 'queued')`);
    let resume!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => { resume = resolve; });
    const called = new Promise<void>((resolve) => { started = resolve; });
    const clock = vi.spyOn(fake, "clock").mockImplementation(async () => { started(); await waiting; return { entryId: "guarded-entry" }; });
    try {
      const first = jobs.processMirrorQueue(new Date(), fake, { employeeId: p.employeeId });
      await called;
      await jobs.processMirrorQueue(new Date(), fake, { employeeId: p.employeeId });
      await jobs.runJibbleRepair(new Date(), fake);
      expect(clock).toHaveBeenCalledTimes(1);
      const [guard] = await rows<{ request_id: string }>(sql`select request_id from time.jibble_operation_guard where employee_id = ${p.employeeId}`);
      expect(clock.mock.calls[0][2]?.requestId).toBe(guard.request_id);
      resume();
      await first;
      expect((await logOf(p.employeeId))[0].status).toBe("sent");
      expect(await rows(sql`select 1 from time.jibble_operation_guard where employee_id = ${p.employeeId}`)).toHaveLength(0);
    } finally { resume(); clock.mockRestore(); delete process.env.JIBBLE_COORDINATION_ENABLED; delete process.env.JIBBLE_SELF_TEST_EMAILS; }
  });

  it("keeps an ambiguous guarded send blocked instead of sending it again", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("GuardedTimeout");
    process.env.JIBBLE_SELF_TEST_EMAILS = p.user.email;
    await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'clock_in', now() - interval '30 minutes')`);
    await db.execute(sql`insert into time.jibble_link_log (employee_id, action, status) values (${p.employeeId}, 'In', 'queued')`);
    const clock = vi.spyOn(fake, "clock").mockRejectedValue(new JibbleError(null, "timeout"));
    try {
      await jobs.processMirrorQueue(new Date(), fake, { employeeId: p.employeeId });
      await jobs.processMirrorQueue(new Date(), fake, { employeeId: p.employeeId });
      expect(clock).toHaveBeenCalledTimes(1);
      expect(await rows(sql`select 1 from time.jibble_operation_guard where employee_id = ${p.employeeId} and phase = 'uncertain'`)).toHaveLength(1);
    } finally {
      clock.mockRestore(); delete process.env.JIBBLE_COORDINATION_ENABLED; delete process.env.JIBBLE_SELF_TEST_EMAILS;
      await db.execute(sql`delete from time.jibble_operation_guard where employee_id = ${p.employeeId}`);
      await db.execute(sql`delete from time.jibble_link_log where employee_id = ${p.employeeId}`);
    }
  });

  it("records the actual fallback request ID before sending a guarded break clock-out", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("GuardedFallback");
    process.env.JIBBLE_SELF_TEST_EMAILS = p.user.email;
    await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'clock_in', now() - interval '30 minutes'), (${p.employeeId}, 'break_start', now() - interval '5 minutes')`);
    await db.execute(sql`insert into time.jibble_link_log (employee_id, action, status) values (${p.employeeId}, 'StartBreak', 'queued')`);
    let started!: () => void;
    let resume!: () => void;
    const called = new Promise<void>((resolve) => { started = resolve; });
    const waiting = new Promise<void>((resolve) => { resume = resolve; });
    const clock = vi.spyOn(fake, "clock").mockImplementation(async (_personId, action) => {
      if (action === "StartBreak") throw new JibbleError(422, "no break available");
      started(); await waiting; return { entryId: randomUUID() };
    });
    const running = jobs.processMirrorQueue(new Date(), fake, { employeeId: p.employeeId });
    try {
      await called;
      const [guard] = await rows<{ action: string; request_id: string }>(sql`select action, request_id from time.jibble_operation_guard where employee_id = ${p.employeeId}`);
      expect(guard.action).toBe("Out");
      expect(clock.mock.calls[1][2]?.requestId).toBe(guard.request_id);
    } finally { resume(); await running; clock.mockRestore(); delete process.env.JIBBLE_COORDINATION_ENABLED; delete process.env.JIBBLE_SELF_TEST_EMAILS; }
    expect((await logOf(p.employeeId))[0].status).toBe("sent");
  });

  it("does not send a queued call after the person's monitoring permission is unavailable", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("GuardedNoPermission");
    await db.execute(sql`insert into time.jibble_link_log (employee_id, action, status) values (${p.employeeId}, 'In', 'queued')`);
    try {
      await jobs.processMirrorQueue(new Date(), fake, { employeeId: p.employeeId });
      expect(fake.calls.filter((call) => call.personId === p.jibbleId)).toHaveLength(0);
      expect((await logOf(p.employeeId))[0]).toMatchObject({ status: "queued", last_error: "sending permission changed: review required" });
    } finally {
      await db.execute(sql`delete from time.jibble_link_log where employee_id = ${p.employeeId}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
    }
  });

  it("rechecks permission after a slow status lookup before sending", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("GuardedPermissionChange");
    process.env.JIBBLE_SELF_TEST_EMAILS = p.user.email;
    await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'clock_in', now() - interval '30 minutes')`);
    await db.execute(sql`insert into time.jibble_link_log (employee_id, action, status, attempts) values (${p.employeeId}, 'In', 'queued', 1)`);
    const lookup = vi.spyOn(fake, "latestState").mockImplementation(async () => { delete process.env.JIBBLE_SELF_TEST_EMAILS; return "out"; });
    try {
      await jobs.processMirrorQueue(new Date(), fake, { employeeId: p.employeeId });
      expect(fake.calls.filter((call) => call.personId === p.jibbleId)).toHaveLength(0);
      expect((await logOf(p.employeeId))[0]).toMatchObject({ status: "queued", last_error: "sending permission changed: review required" });
    } finally {
      lookup.mockRestore();
      await db.execute(sql`delete from time.jibble_link_log where employee_id = ${p.employeeId}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
      delete process.env.JIBBLE_SELF_TEST_EMAILS;
    }
  });

  it("does not replay a queued clock-in after ELEVATE has already clocked out", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("GuardedSuperseded");
    process.env.JIBBLE_SELF_TEST_EMAILS = p.user.email;
    const events = await rows<{ id: string; type: string }>(sql`insert into time.clock_events (employee_id, type, occurred_at)
      values (${p.employeeId}, 'clock_in', now() - interval '2 minutes'), (${p.employeeId}, 'clock_out', now() - interval '1 minute') returning id, type`);
    for (const event of events) await db.execute(sql`insert into time.jibble_link_log (employee_id, event_id, action, status) values (${p.employeeId}, ${event.id}, ${event.type === "clock_in" ? "In" : "Out"}, 'queued')`);
    try {
      await jobs.processMirrorQueue(new Date(), fake, { employeeId: p.employeeId });
      expect(fake.calls.filter((call) => call.personId === p.jibbleId).map((call) => call.action)).toEqual(["Out"]);
      expect((await logOf(p.employeeId)).find((call) => call.action === "In")).toMatchObject({ status: "skipped", last_error: "superseded by current ELEVATE status" });
    } finally {
      await db.execute(sql`delete from time.jibble_link_log where employee_id = ${p.employeeId}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
      delete process.env.JIBBLE_SELF_TEST_EMAILS;
    }
  });

  it("drains a newer clock-out queued while a guarded clock-in is in flight", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("GuardedNewEvent");
    process.env.JIBBLE_SELF_TEST_EMAILS = p.user.email;
    const [start] = await rows<{ id: string }>(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'clock_in', now() - interval '1 minute') returning id`);
    await db.execute(sql`insert into time.jibble_link_log (employee_id, event_id, action, status) values (${p.employeeId}, ${start.id}, 'In', 'queued')`);
    let started!: () => void;
    let resume!: () => void;
    const called = new Promise<void>((resolve) => { started = resolve; });
    const waiting = new Promise<void>((resolve) => { resume = resolve; });
    const seen: string[] = [];
    const clock = vi.spyOn(fake, "clock").mockImplementation(async (_personId, action) => {
      seen.push(action);
      if (action === "In") { started(); await waiting; }
      return { entryId: randomUUID() };
    });
    const running = jobs.processMirrorQueue(new Date(), fake, { employeeId: p.employeeId });
    try {
      await called;
      const [end] = await rows<{ id: string }>(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'clock_out', now()) returning id`);
      await db.execute(sql`insert into time.jibble_link_log (employee_id, event_id, action, status) values (${p.employeeId}, ${end.id}, 'Out', 'queued')`);
    } finally { resume(); }
    try {
      await running;
      expect(seen).toEqual(["In", "Out"]);
      expect((await logOf(p.employeeId)).map((item) => item.status)).toEqual(["sent", "sent"]);
    } finally {
      clock.mockRestore();
      await db.execute(sql`delete from time.jibble_link_log where employee_id = ${p.employeeId}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
      delete process.env.JIBBLE_SELF_TEST_EMAILS;
    }
  });

  it("does not requeue a failed call when another operation needs review", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("GuardedRetry");
    const [row] = await rows<{ id: string }>(sql`insert into time.jibble_link_log (employee_id, action, status, source) values (${p.employeeId}, 'In', 'failed', 'event') returning id`);
    const { claimJibbleOperation, finishJibbleOperation } = await import("@/modules/jibble/operation-guard");
    const token = (await claimJibbleOperation(p.employeeId, { kind: "send" }))!;
    try {
      as(hr);
      expect((await actions.retryJibbleSend({ logId: row.id })).ok).toBe(false);
      expect((await logOf(p.employeeId))[0].status).toBe("failed");
    } finally {
      await finishJibbleOperation(p.employeeId, token);
      await db.execute(sql`delete from time.jibble_link_log where employee_id = ${p.employeeId}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
    }
  });

  it("confirms an uncertain request only by its exact Jibble entry, without replaying it", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("ConfirmGuarded");
    process.env.JIBBLE_SELF_TEST_EMAILS = p.user.email;
    const [log] = await rows<{ id: string }>(sql`insert into time.jibble_link_log (employee_id, action, status) values (${p.employeeId}, 'In', 'queued') returning id`);
    const requestId = randomUUID();
    const { claimJibbleOperation, markJibbleInFlight, markJibbleUncertain } = await import("@/modules/jibble/operation-guard");
    const token = (await claimJibbleOperation(p.employeeId, { kind: "send" }))!;
    await markJibbleInFlight(p.employeeId, token, { action: "In", jibblePersonId: p.jibbleId, logId: log.id, requestId });
    try {
      as(hr);
      expect((await actions.confirmUncertainJibbleOperation({ employeeId: p.employeeId })).ok).toBe(false); // Still in flight.
      await markJibbleUncertain(p.employeeId, token);
      as(p.user);
      expect((await actions.confirmUncertainJibbleOperation({ employeeId: p.employeeId })).ok).toBe(false);
      as(hr);
      expect((await actions.confirmUncertainJibbleOperation({ employeeId: p.employeeId })).ok).toBe(false); // Not found is not proof of failure.
      expect(await rows(sql`select 1 from time.jibble_operation_guard where employee_id = ${p.employeeId}`)).toHaveLength(1);
      const at = new Date().toISOString();
      fake.evidence.set(requestId, { id: requestId, personId: p.jibbleId, state: "in", time: at, createdAt: at, updatedAt: at, clientType: "Web", elevateOrigin: true, hasDeviceEvidence: true });
      expect((await actions.confirmUncertainJibbleOperation({ employeeId: p.employeeId })).ok).toBe(true);
      expect(await rows(sql`select 1 from time.jibble_operation_guard where employee_id = ${p.employeeId}`)).toHaveLength(0);
      expect((await logOf(p.employeeId))[0].status).toBe("sent");
      expect(fake.calls.filter((call) => call.personId === p.jibbleId)).toHaveLength(0);
      expect(await rows(sql`select 1 from ops.audit_log where action = 'jibble.operation_confirmed' and target_id = ${p.employeeId}`)).toHaveLength(1);
    } finally {
      await db.execute(sql`delete from time.jibble_operation_guard where employee_id = ${p.employeeId}`);
      await db.execute(sql`delete from time.jibble_link_log where employee_id = ${p.employeeId}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
      delete process.env.JIBBLE_SELF_TEST_EMAILS;
    }
  });

  it("preserves a guarded old call when HR resumes sending", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("GuardedResume");
    await db.execute(sql`insert into time.jibble_link_log (employee_id, action, status, created_at) values (${p.employeeId}, 'In', 'queued', now() - interval '20 minutes')`);
    const { claimJibbleOperation, finishJibbleOperation } = await import("@/modules/jibble/operation-guard");
    const token = (await claimJibbleOperation(p.employeeId, { kind: "send" }))!;
    try {
      as(hr);
      expect((await actions.setJibblePaused({ paused: false })).ok).toBe(true);
      expect((await logOf(p.employeeId))[0].status).toBe("queued");
    } finally {
      await finishJibbleOperation(p.employeeId, token);
      await db.execute(sql`delete from time.jibble_link_log where employee_id = ${p.employeeId}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
    }
  });

  it("holds a stale call for review rather than replaying it on resume", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("StaleResume");
    await db.execute(sql`insert into time.jibble_link_log (employee_id, action, status, created_at) values (${p.employeeId}, 'In', 'queued', now() - interval '20 minutes')`);
    try {
      as(hr);
      expect((await actions.setJibblePaused({ paused: false })).ok).toBe(true);
      expect((await logOf(p.employeeId))[0]).toMatchObject({ status: "queued", last_error: "stale call: review current status" });
      expect(fake.calls.filter((call) => call.personId === p.jibbleId)).toHaveLength(0);
    } finally {
      await db.execute(sql`delete from time.jibble_link_log where employee_id = ${p.employeeId}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
    }
  });

  it("records a failed call as reviewed only when fresh statuses match, without changing its failure", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("ReviewFailure");
    process.env.JIBBLE_SELF_TEST_EMAILS = p.user.email;
    const [row] = await rows<{ id: string }>(sql`insert into time.jibble_link_log (employee_id, action, status, source) values (${p.employeeId}, 'Out', 'failed', 'event') returning id`);
    try {
      as(p.user);
      expect((await actions.reviewFailedJibbleCall({ logId: row.id })).ok).toBe(false);
      as(hr);
      fake.states.set(p.jibbleId, "in");
      expect((await actions.reviewFailedJibbleCall({ logId: row.id })).ok).toBe(false);
      fake.states.set(p.jibbleId, "out");
      expect((await actions.reviewFailedJibbleCall({ logId: row.id })).ok).toBe(true);
      expect((await actions.reviewFailedJibbleCall({ logId: row.id })).ok).toBe(false);
      expect((await logOf(p.employeeId))[0].status).toBe("failed");
      expect(await rows(sql`select 1 from time.jibble_call_reviews where log_id = ${row.id}`)).toHaveLength(1);
      expect(await rows(sql`select 1 from ops.audit_log where action = 'jibble.failure_reviewed' and target_id = ${p.employeeId}`)).toHaveLength(1);
      expect((await queries.getJibbleOverview({ search: "ReviewFailure", status: "failed" })).log.find((l) => l.id === row.id)?.reviewed).toBe(true);
    } finally {
      await db.execute(sql`delete from time.jibble_link_log where employee_id = ${p.employeeId}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
      delete process.env.JIBBLE_SELF_TEST_EMAILS;
    }
  });

  it("does not mark a failed call reviewed when ELEVATE changes during the Jibble lookup", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("ReviewChanged");
    process.env.JIBBLE_SELF_TEST_EMAILS = p.user.email;
    const [row] = await rows<{ id: string }>(sql`insert into time.jibble_link_log (employee_id, action, status, source) values (${p.employeeId}, 'Out', 'failed', 'event') returning id`);
    const state = vi.spyOn(fake, "latestState").mockImplementation(async () => {
      await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'clock_in', now())`);
      return "out";
    });
    try {
      as(hr);
      expect((await actions.reviewFailedJibbleCall({ logId: row.id })).ok).toBe(false);
      expect(await rows(sql`select 1 from time.jibble_call_reviews where log_id = ${row.id}`)).toHaveLength(0);
    } finally {
      state.mockRestore();
      await db.execute(sql`delete from time.jibble_link_log where employee_id = ${p.employeeId}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
      delete process.env.JIBBLE_SELF_TEST_EMAILS;
    }
  });
  async function queued(label: string, steps: string[]) {
    const team = await makeTeam();
    const p = await person(label, { teamId: team });
    const [ev] = await rows<{ id: string }>(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'clock_in', ${iso(HOUR)}) returning id`);
    const ids = [ev.id];
    for (let i = 1; i < steps.length; i++) {
      const [e] = await rows<{ id: string }>(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, ${i % 2 ? "clock_out" : "clock_in"}, ${iso(HOUR - i * MIN)}) returning id`);
      ids.push(e.id);
    }
    for (let i = 0; i < steps.length; i++) {
      await db.execute(sql`insert into time.jibble_link_log (employee_id, event_id, action, created_at) values (${p.employeeId}, ${ids.at(i)}, ${steps.at(i)}, now() - (${steps.length - i} * interval '1 second'))`);
    }
    return p;
  }

  it("sends waiting calls in the order the clicks happened and marks them sent", async () => {
    const p = await queued("Order", ["In", "Out"]);
    const run = await jobs.processMirrorQueue();
    expect(run.sent).toBeGreaterThanOrEqual(2);
    expect(fake.calls.filter((c) => c.personId === p.jibbleId).map((c) => c.action)).toEqual(["In", "Out"]);
    expect((await logOf(p.employeeId)).map((l) => l.status)).toEqual(["sent", "sent"]);
    await jobs.processMirrorQueue();
    expect(fake.calls.filter((c) => c.personId === p.jibbleId)).toHaveLength(2); // nothing is sent twice
  });

  it("retries network trouble with a growing delay, keeps later calls waiting, and gives up after six tries", async () => {
    const p = await queued("Retry", ["In", "Out"]);
    fake.fail = (id) => (id === p.jibbleId ? new JibbleError(null, "timeout") : null);
    const start = new Date(Date.now() + 10_000); // a few seconds ahead, so a database clock that runs slightly fast cannot make the call look not yet due
    expect(await jobs.processMirrorQueue(start)).toMatchObject({ retrying: expect.any(Number) });
    const log = await logOf(p.employeeId);
    expect(log.map((l) => `${l.action}:${l.status}:${l.attempts}`)).toEqual(["In:queued:1", "Out:queued:0"]); // Out waits behind In
    const [due] = await rows<{ next: Date }>(sql`select next_attempt_at as next from time.jibble_link_log where employee_id = ${p.employeeId} and action = 'In'`);
    expect(new Date(due.next).getTime() - start.getTime()).toBeGreaterThanOrEqual(59_000);

    // not due yet: nothing happens
    await jobs.processMirrorQueue(new Date(start.getTime() + 30_000));
    expect((await logOf(p.employeeId))[0].attempts).toBe(1);

    // it comes back: the first call goes through, and the second follows in the same run
    fake.fail = () => null;
    fake.states.set(p.jibbleId, "out");
    await jobs.processMirrorQueue(new Date(start.getTime() + 2 * MIN));
    expect((await logOf(p.employeeId)).map((l) => l.status)).toEqual(["sent", "sent"]);

    // a call that never works is given up on after six tries
    const q = await queued("GiveUp", ["In"]);
    fake.states.set(q.jibbleId, "out");
    fake.fail = (id) => (id === q.jibbleId ? new JibbleError(503, "request refused") : null);
    let at = Date.now() + MIN;
    for (let i = 0; i < 6; i++) {
      await jobs.processMirrorQueue(new Date(at));
      at += 31 * MIN;
    }
    const [final] = await logOf(q.employeeId);
    expect(final).toMatchObject({ status: "failed", attempts: 6 });
    expect(final.last_error).toBe("http 503: request refused");
  });

  it("treats 'already in that state' as sent, and a refusal as final", async () => {
    const dup = await queued("Dup", ["In"]);
    const refused = await queued("Refused", ["In"]);
    fake.states.set(dup.jibbleId, "in");
    fake.fail = (id) => (id === dup.jibbleId ? new JibbleError(409, "conflict") : id === refused.jibbleId ? new JibbleError(400, "request refused") : null);
    await jobs.processMirrorQueue();
    expect((await logOf(dup.employeeId))[0]).toMatchObject({ status: "sent", last_error: "already in that state (checked)" });
    expect((await logOf(refused.employeeId))[0]).toMatchObject({ status: "failed", attempts: 1 });
  });

  it("tells HR once a day when the token is rejected, and lets HR retry a failed call", async () => {
    await db.execute(sql`delete from ops.notifications where kind = 'jibble.auth'`);
    const p = await queued("Token", ["In"]);
    fake.fail = () => new JibbleError(401, "token rejected");
    await jobs.processMirrorQueue();
    await jobs.processMirrorQueue(); // nothing left to send, and no second alert
    const alerts = await rows<{ title: string }>(sql`select title from ops.notifications where kind = 'jibble.auth' and user_id = ${hr.id}`);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].title).toBe("ELEVATE cannot sign in to Jibble");

    const [row] = await rows<{ id: string }>(sql`select id from time.jibble_link_log where employee_id = ${p.employeeId}`);
    as(hr);
    expect(await actions.retryJibbleSend({ logId: randomUUID() })).toEqual({ ok: false, error: "This call cannot be retried. Check the person's current status in ELEVATE and Jibble." });
    fake.fail = () => null;
    fake.states.set(p.jibbleId, "out");
    expect((await actions.retryJibbleSend({ logId: row.id })).ok).toBe(true);
    expect((await logOf(p.employeeId))[0]).toMatchObject({ status: "sent" });
    expect((await actions.retryJibbleSend({ logId: row.id })).ok).toBe(false);
    expect(await rows(sql`select 1 from ops.audit_log where action = 'jibble.retry' and actor_user_id = ${hr.id}`)).toHaveLength(1);
  });

  it("refuses to replay a stale failed call", async () => {
    const p = await queued("OldRetry", ["Out"]);
    const [row] = await rows<{ id: string }>(sql`update time.jibble_link_log set status = 'failed', attempts = 1, created_at = now() - interval '11 minutes' where employee_id = ${p.employeeId} returning id`);
    as(hr);
    expect((await actions.retryJibbleSend({ logId: row.id })).ok).toBe(false);
    expect((await logOf(p.employeeId))[0].status).toBe("failed");
    expect(fake.calls.filter((c) => c.personId === p.jibbleId)).toHaveLength(0);
  });

  it("does not retry when another call has the same creation timestamp", async () => {
    const p = await queued("SameTimeRetry", ["In", "Out"]);
    const [row] = await rows<{ id: string }>(sql`update time.jibble_link_log set status = 'failed', attempts = 1 where employee_id = ${p.employeeId} and action = 'In' returning id`);
    await db.execute(sql`update time.jibble_link_log set created_at = now() where employee_id = ${p.employeeId}`);
    as(hr);
    expect((await actions.retryJibbleSend({ logId: row.id })).ok).toBe(false);
    expect(fake.calls.filter((c) => c.personId === p.jibbleId)).toHaveLength(0);
  });
});

describe("matching people to Jibble accounts", () => {
  it("requires HR approval for a system-origin Jibble proposal and prevents duplicate entry proposals", async () => {
    const p = await person("SystemCorrection");
    const lead = await person("SystemCorrectionLead");
    await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${lead.user.id}, 'team_lead')`);
    await db.execute(sql`update core.employees set manager_id = ${lead.employeeId} where id = ${p.employeeId}`);
    const entryId = randomUUID();
    process.env.JIBBLE_SELF_TEST_EMAILS = p.user.email;
    const at = iso(30 * MIN);
    const proposed = JSON.stringify([{ type: "clock_in", at }]);
    fake.evidence.set(entryId, { id: entryId, personId: p.jibbleId, state: "in", time: at, createdAt: at, updatedAt: at, clientType: "Desktop", elevateOrigin: false, hasDeviceEvidence: true });
    fake.states.set(p.jibbleId, "in");
    const [correction] = await rows<{ id: string }>(sql`insert into time.clock_corrections
      (employee_id, requested_by, origin, source_jibble_person_id, source_jibble_entry_id, reason, proposed)
      values (${p.employeeId}, null, 'jibble', ${p.jibbleId}, ${entryId}, 'Jibble time entry for review', ${proposed}::jsonb) returning id`);
    expect(await rows(sql`select 1 from time.v_clock_events where employee_id = ${p.employeeId}`)).toHaveLength(0);
    await expect(db.execute(sql`insert into time.clock_corrections (employee_id, requested_by, origin, source_jibble_person_id, source_jibble_entry_id, reason, proposed)
      values (${p.employeeId}, null, 'jibble', ${p.jibbleId}, ${entryId}, 'Duplicate', ${proposed}::jsonb)`)).rejects.toThrow();
    await expect(db.execute(sql`insert into time.clock_corrections (employee_id, requested_by, origin, source_jibble_person_id, source_jibble_entry_id, reason, proposed)
      values (${p.employeeId}, ${hr.id}, 'jibble', ${p.jibbleId}, ${randomUUID()}, 'Invalid requester', ${proposed}::jsonb)`)).rejects.toThrow();
    await expect(db.execute(sql`insert into time.clock_corrections (employee_id, requested_by, origin, reason, proposed)
      values (${p.employeeId}, null, 'jibble', 'Missing source', ${proposed}::jsonb)`)).rejects.toThrow();
    as({ ...lead.user, roles: ["team_lead", "employee"] });
    expect((await attendance.decideCorrection({ correctionId: correction.id, decision: "approve" })).ok).toBe(false);
    as(hr);
    fake.evidence.set(entryId, { ...fake.evidence.get(entryId)!, updatedAt: new Date(Date.parse(at) + 1000).toISOString() });
    expect((await attendance.decideCorrection({ correctionId: correction.id, decision: "approve" })).ok).toBe(false);
    fake.evidence.set(entryId, { ...fake.evidence.get(entryId)!, updatedAt: at });
    fake.states.set(p.jibbleId, "out");
    expect((await attendance.decideCorrection({ correctionId: correction.id, decision: "approve" })).ok).toBe(false);
    fake.states.set(p.jibbleId, "in");
    expect((await attendance.decideCorrection({ correctionId: correction.id, decision: "approve" })).ok).toBe(true);
    expect(await rows(sql`select 1 from time.v_clock_events where employee_id = ${p.employeeId} and source = 'admin_correction'`)).toHaveLength(1);
  });
  it("shows guarded operations and open mismatches separately from historical call failures", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("ExceptionList");
    const { claimJibbleOperation, finishJibbleOperation } = await import("@/modules/jibble/operation-guard");
    const token = (await claimJibbleOperation(p.employeeId, { kind: "send" }))!;
    await db.execute(sql`insert into time.jibble_mismatches (employee_id, kind) values (${p.employeeId}, 'working_jibble_out')`);
    try {
      as(hr);
      const overview = await queries.getJibbleOverview();
      expect(overview.exceptions.rows.filter((item) => item.name.startsWith("ExceptionList")).map((item) => item.category).sort()).toEqual(["mismatch", "operation"]);
    } finally {
      await finishJibbleOperation(p.employeeId, token);
      await db.execute(sql`delete from time.jibble_mismatches where employee_id = ${p.employeeId}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
    }
  });

  it("paginates open exceptions beyond the first page", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const label = uniq("ExceptionBatch");
    await db.execute(sql`insert into core.employees (legal_first_name, legal_last_name, work_email, status)
      select ${label}, n::text, ${label} || n::text || '@example.com', 'active' from generate_series(1, 30) n`);
    await db.execute(sql`insert into time.jibble_mismatches (employee_id, kind)
      select id, 'working_jibble_out' from core.employees where legal_first_name = ${label}`);
    try {
      as(hr);
      const first = (await queries.getJibbleOverview({ exceptionPage: "1" })).exceptions;
      const second = (await queries.getJibbleOverview({ exceptionPage: "2" })).exceptions;
      expect(first.total).toBeGreaterThanOrEqual(30);
      expect(first.rows.length).toBe(25);
      const matches = [...first.rows, ...second.rows].filter((item) => item.name.startsWith(label));
      expect(matches).toHaveLength(30);
      expect(new Set(matches.map((item) => item.id)).size).toBe(30);
    } finally {
      await db.execute(sql`delete from time.jibble_mismatches where employee_id in (select id from core.employees where legal_first_name = ${label})`);
      await db.execute(sql`delete from core.employees where legal_first_name = ${label}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
    }
  });

  it("lets HR review an open mismatch only after current statuses align", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("MismatchReview");
    process.env.JIBBLE_SELF_TEST_EMAILS = p.user.email;
    await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'clock_in', now() - interval '30 minutes')`);
    const [issue] = await rows<{ id: string }>(sql`insert into time.jibble_mismatches (employee_id, kind) values (${p.employeeId}, 'working_jibble_out') returning id`);
    try {
      as(p.user);
      expect((await actions.reviewJibbleMismatch({ mismatchId: issue.id })).ok).toBe(false);
      as(hr);
      fake.states.set(p.jibbleId, "out");
      expect((await actions.reviewJibbleMismatch({ mismatchId: issue.id })).ok).toBe(false);
      fake.states.set(p.jibbleId, "in");
      expect((await actions.reviewJibbleMismatch({ mismatchId: issue.id })).ok).toBe(true);
      expect(await rows(sql`select 1 from time.jibble_mismatches where id = ${issue.id} and resolved_by = ${hr.id} and resolved_at is not null`)).toHaveLength(1);
      expect(await rows(sql`select 1 from ops.audit_log where action = 'jibble.mismatch_reviewed' and target_id = ${p.employeeId}`)).toHaveLength(1);
    } finally {
      await db.execute(sql`delete from time.jibble_mismatches where id = ${issue.id}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
      delete process.env.JIBBLE_SELF_TEST_EMAILS;
    }
  });
  it("requires documented HR review and no pending correction for a Jibble-only incident", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("JibbleOnlyReview");
    process.env.JIBBLE_SELF_TEST_EMAILS = p.user.email;
    const [issue] = await rows<{ id: string }>(sql`insert into time.jibble_mismatches (employee_id, kind, family) values (${p.employeeId}, 'possible_jibble_only', 'out') returning id`);
    const [correction] = await rows<{ id: string }>(sql`insert into time.clock_corrections (employee_id, requested_by, reason, proposed) values (${p.employeeId}, ${p.user.id}, 'Review requested', '[]'::jsonb) returning id`);
    const note = "Checked the Jibble entry and time correction.";
    try {
      fake.states.set(p.jibbleId, "out");
      as(p.user);
      expect((await actions.reviewJibbleMismatch({ mismatchId: issue.id, note })).ok).toBe(false);
      as(hr);
      expect((await actions.reviewJibbleMismatch({ mismatchId: issue.id })).ok).toBe(false);
      expect((await actions.reviewJibbleMismatch({ mismatchId: issue.id, note })).ok).toBe(false);
      await db.execute(sql`update time.clock_corrections set status = 'rejected' where id = ${correction.id}`);
      fake.states.set(p.jibbleId, "in");
      expect((await actions.reviewJibbleMismatch({ mismatchId: issue.id, note })).ok).toBe(false);
      fake.states.set(p.jibbleId, "out");
      expect((await actions.reviewJibbleMismatch({ mismatchId: issue.id, note })).ok).toBe(true);
      expect(await rows(sql`select 1 from time.jibble_mismatches where id = ${issue.id} and resolved_by = ${hr.id} and resolution = ${`reviewed: ${note}`}`)).toHaveLength(1);
      expect(await rows(sql`select 1 from ops.audit_log where action = 'jibble.mismatch_reviewed' and target_id = ${p.employeeId} and metadata->>'note' = ${note}`)).toHaveLength(1);
    } finally {
      await db.execute(sql`delete from time.clock_corrections where id = ${correction.id}`);
      await db.execute(sql`delete from time.jibble_mismatches where id = ${issue.id}`);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
      delete process.env.JIBBLE_SELF_TEST_EMAILS;
    }
  });
  it("does not change a person's match while a guarded operation is active", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("GuardedMapping");
    const { claimJibbleOperation, finishJibbleOperation } = await import("@/modules/jibble/operation-guard");
    const token = (await claimJibbleOperation(p.employeeId, { kind: "send" }))!;
    try {
      as(hr);
      expect((await actions.setJibblePerson({ employeeId: p.employeeId, jibblePersonId: "" })).ok).toBe(false);
      expect(await rows(sql`select 1 from time.jibble_people where employee_id = ${p.employeeId} and jibble_person_id = ${p.jibbleId}`)).toHaveLength(1);
    } finally {
      await finishJibbleOperation(p.employeeId, token);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
    }
  });

  it("does not automatically match a person with a guarded operation", async () => {
    process.env.JIBBLE_COORDINATION_ENABLED = "true";
    const p = await person("GuardedSync", { mapped: false });
    fake.people = [{ id: p.jibbleId, email: p.user.email, fullName: "Guarded Sync", status: "Active" }];
    const { claimJibbleOperation, finishJibbleOperation } = await import("@/modules/jibble/operation-guard");
    const token = (await claimJibbleOperation(p.employeeId, { kind: "send" }))!;
    try {
      await jobs.syncJibblePeople(fake);
      expect(await rows(sql`select 1 from time.jibble_people where employee_id = ${p.employeeId}`)).toHaveLength(0);
    } finally {
      await finishJibbleOperation(p.employeeId, token);
      delete process.env.JIBBLE_COORDINATION_ENABLED;
    }
  });
  it("matches by work email regardless of case, keeps hand-made matches, and never gives one Jibble account to two people", async () => {
    const a = await person("MatchA", { mapped: false });
    const b = await person("MatchB", { mapped: false });
    const manual = await person("MatchManual"); // already matched by hand
    const dupe = await person("MatchDupe", { mapped: false });
    const aId = randomUUID();
    const bId = randomUUID();
    fake.people = [
      { id: aId, email: a.user.email.toUpperCase(), fullName: "A", status: "Active" },
      { id: bId, email: b.user.email, fullName: "B", status: "Active" },
      { id: randomUUID(), email: manual.user.email, fullName: "M", status: "Active" }, // would override the hand-made match
      { id: bId, email: dupe.user.email, fullName: "D", status: "Active" }, // same Jibble id as B
    ];
    const result = await jobs.syncJibblePeople(fake);
    expect(result.jibblePeople).toBe(4);
    const mapOf = (e: string) => rows<{ jibble_person_id: string; matched_by: string }>(sql`select jibble_person_id, matched_by from time.jibble_people where employee_id = ${e}`);
    expect(await mapOf(a.employeeId)).toEqual([{ jibble_person_id: aId, matched_by: "email" }]);
    expect(await mapOf(manual.employeeId)).toEqual([{ jibble_person_id: manual.jibbleId, matched_by: "manual" }]);
    // B and the duplicate both claim the same Jibble account: exactly one of them gets it
    expect(await rows(sql`select 1 from time.jibble_people where jibble_person_id = ${bId}`)).toHaveLength(1);
    expect((await mapOf(b.employeeId)).length + (await mapOf(dupe.employeeId)).length).toBe(1);
  });

  it("gives a Jibble account held by an archived duplicate to the current record, but never takes it from a current person", async () => {
    // The old record (archived after an import made a duplicate) still holds the Jibble account.
    const oldRecord = await person("OldDupe");
    await rows(sql`update core.employees set archived_at = now() where id = ${oldRecord.employeeId}`);
    const current = await person("NewDupe", { mapped: false });
    fake.people = [{ id: oldRecord.jibbleId, email: current.user.email, fullName: "Same Person", status: "Active" }];
    const result = await jobs.syncJibblePeople(fake);
    expect(result.matched).toBeGreaterThanOrEqual(1);
    expect(await rows(sql`select jibble_person_id from time.jibble_people where employee_id = ${current.employeeId}`)).toEqual([{ jibble_person_id: oldRecord.jibbleId }]);
    expect(await rows(sql`select 1 from time.jibble_people where employee_id = ${oldRecord.employeeId}`)).toHaveLength(0);

    // A current person holding the account is never overridden, by email or by hand.
    const holder = await person("Holder");
    const claimer = await person("Claimer", { mapped: false });
    fake.people = [{ id: holder.jibbleId, email: claimer.user.email, fullName: "Claimer", status: "Active" }];
    await jobs.syncJibblePeople(fake);
    expect(await rows(sql`select 1 from time.jibble_people where employee_id = ${claimer.employeeId}`)).toHaveLength(0);
    expect(await rows(sql`select 1 from time.jibble_people where employee_id = ${holder.employeeId}`)).toHaveLength(1);
    as(hr);
    expect(await actions.setJibblePerson({ employeeId: claimer.employeeId, jibblePersonId: holder.jibbleId })).toEqual({ ok: false, error: "That Jibble account is already matched to someone else." });
  });

  it("lets HR match and unmatch by hand, refusing an account that someone else has, and only HR", async () => {
    const x = await person("HandX", { mapped: false });
    const y = await person("HandY", { mapped: false });
    const id = randomUUID();
    as(hr);
    expect((await actions.setJibblePerson({ employeeId: x.employeeId, jibblePersonId: id })).ok).toBe(true);
    expect(await actions.setJibblePerson({ employeeId: y.employeeId, jibblePersonId: id })).toEqual({ ok: false, error: "That Jibble account is already matched to someone else." });
    expect((await actions.setJibblePerson({ employeeId: y.employeeId, jibblePersonId: "not-an-id" })).ok).toBe(false);
    expect((await actions.setJibblePerson({ employeeId: x.employeeId, jibblePersonId: "" })).ok).toBe(true);
    expect(await rows(sql`select 1 from time.jibble_people where employee_id = ${x.employeeId}`)).toHaveLength(0);

    for (const role of ["team_lead", "recruiter", "executive", "employee"] as RoleSlug[]) {
      as(await makeUser("nojibble", [role]));
      expect(await actions.setJibblePerson({ employeeId: x.employeeId, jibblePersonId: id })).toEqual({ ok: false, error: NO_ACCESS });
      expect(await actions.syncJibblePeopleNow()).toEqual({ ok: false, error: NO_ACCESS });
      expect(await actions.testJibbleConnection()).toEqual({ ok: false, error: NO_ACCESS });
      await expect(queries.getJibbleOverview()).rejects.toThrow();
    }
  });

  it("matches by the email used in Jibble or the member code, and refuses no match or a duplicate", async () => {
    const byEmail = await person("CodeA", { mapped: false });
    const byCode = await person("CodeB", { mapped: false });
    const idA = randomUUID();
    const idB = randomUUID();
    const dupe1 = randomUUID();
    const dupe2 = randomUUID();
    fake.people = [
      { id: idA, email: "codea.jibble@example.com", fullName: "Code A", status: "Active", code: "ZZ-100" },
      { id: idB, email: null, fullName: "Code B", status: "Active", code: "ZZ-200" },
      { id: dupe1, email: "same.jibble@example.com", fullName: "Same One", status: "Active", code: "ZZ-300" },
      { id: dupe2, email: "same.jibble@example.com", fullName: "Same Two", status: "Active", code: "ZZ-301" },
    ];
    as(hr);
    expect((await actions.setJibblePerson({ employeeId: byEmail.employeeId, jibblePersonId: "  CodeA.Jibble@Example.com " })).ok).toBe(true);
    expect((await actions.setJibblePerson({ employeeId: byCode.employeeId, jibblePersonId: "zz-200" })).ok).toBe(true);
    const saved = await rows<{ employee_id: string; jibble_person_id: string; matched_by: string }>(sql`select employee_id, jibble_person_id, matched_by from time.jibble_people where employee_id in (${byEmail.employeeId}, ${byCode.employeeId})`);
    expect(saved.find((r) => r.employee_id === byEmail.employeeId)).toMatchObject({ jibble_person_id: idA, matched_by: "manual" });
    expect(saved.find((r) => r.employee_id === byCode.employeeId)).toMatchObject({ jibble_person_id: idB, matched_by: "manual" });

    const other = await person("CodeC", { mapped: false });
    expect((await actions.setJibblePerson({ employeeId: other.employeeId, jibblePersonId: "nobody@example.com" })).ok).toBe(false);
    expect(await actions.setJibblePerson({ employeeId: other.employeeId, jibblePersonId: "same.jibble@example.com" })).toEqual({ ok: false, error: "More than one Jibble account has that. Paste the Jibble person id instead." });
    expect(await actions.setJibblePerson({ employeeId: other.employeeId, jibblePersonId: "ZZ-100" })).toEqual({ ok: false, error: "That Jibble account is already matched to someone else." });
    expect(await rows(sql`select 1 from time.jibble_people where employee_id = ${other.employeeId}`)).toHaveLength(0);
    fake.people = [];
  });

  it("tests the connection and shows HR the overview", async () => {
    fake.people = [{ id: randomUUID(), email: "x@example.com", fullName: "X", status: "Active" }];
    as(hr);
    expect(await actions.testJibbleConnection()).toEqual({ ok: true, data: { people: 1, breaks: 0 } });
    fake.breaks = [{ id: randomUUID(), name: "15 minute break", durationMinutes: 15 }];
    expect(await actions.testJibbleConnection()).toEqual({ ok: true, data: { people: 1, breaks: 1 } });
    fake.listPeople = async () => {
      throw new JibbleError(401, "token rejected");
    };
    expect(await actions.testJibbleConnection()).toEqual({ ok: false, error: "Jibble rejected the access token. It may have expired." });
    const overview = await queries.getJibbleOverview();
    expect(overview).toMatchObject({ configured: true, mode: "mirror", breakMode: "native", toleranceMinutes: 15 });
    expect(overview.people.length).toBeGreaterThan(0);
    process.env.JIBBLE_MIRROR_ENABLED = "false";
    expect((await queries.getJibbleOverview()).mode).toBe("fallback");
    setJibbleClient(null);
    expect((await queries.getJibbleOverview()).configured).toBe(false);
    expect(await actions.testJibbleConnection()).toEqual({ ok: false, error: "Jibble is not set up yet. Add the access token on the server first." });
  });

  it("shows ELEVATE clock-in and clock-out together without treating breaks as shifts", async () => {
    const p = await person("ShiftSummary");
    const [start] = await rows<{ id: string }>(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'clock_in', ${iso(3 * HOUR)}) returning id`);
    await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'break_start', ${iso(2 * HOUR)}), (${p.employeeId}, 'break_end', ${iso(2 * HOUR - 15 * MIN)}), (${p.employeeId}, 'clock_out', ${iso(HOUR)})`);
    await db.execute(sql`insert into time.jibble_link_log (employee_id, event_id, action, status) values (${p.employeeId}, ${start.id}, 'In', 'sent')`);
    as(hr);
    const shift = (await queries.getJibbleOverview()).shifts.find((s) => s.id === start.id);
    expect(shift?.clockIn).toBeTruthy();
    expect(shift?.clockOut).not.toBeNull();
  });

  it("uses the viewer's saved time zone and falls back to Phoenix", async () => {
    as(hr);
    const [viewer] = await rows<{ id: string }>(sql`select id from core.employees where user_id = ${hr.id} and archived_at is null limit 1`);
    await db.execute(sql`insert into time.clock_prefs (employee_id, time_zone) values (${viewer.id}, 'Asia/Manila') on conflict (employee_id) do update set time_zone = excluded.time_zone`);
    try {
      expect((await queries.getJibbleOverview()).viewerTimeZone).toBe("Asia/Manila");
      await db.execute(sql`update time.clock_prefs set time_zone = null where employee_id = ${viewer.id}`);
      expect((await queries.getJibbleOverview()).viewerTimeZone).toBe("America/Phoenix");
    } finally {
      await db.execute(sql`delete from time.clock_prefs where employee_id = ${viewer.id}`);
    }
  });

  it("filters and pages retained call history beyond the most recent 100 calls", async () => {
    const p = await person("HistoryFilter");
    await db.execute(sql`insert into time.jibble_link_log (employee_id, action, status, source, created_at)
      select ${p.employeeId}, 'In', 'failed', 'repair', now() - n * interval '1 second' from generate_series(1, 110) n`);
    as(hr);
    const page = await queries.getJibbleOverview({ search: "HistoryFilter", status: "failed", page: "5" });
    expect(page.callHistory).toMatchObject({ total: 110, page: 5, pages: 5, from: 101, to: 110 });
    expect(page.log).toHaveLength(10);
    expect(page.log.every((l) => l.name.includes("HistoryFilter") && l.status === "failed")).toBe(true);
    const none = await queries.getJibbleOverview({ search: "HistoryFilter%", status: "failed" });
    expect(none.callHistory.total).toBe(0);
    const [employee] = await rows<{ last: string }>(sql`update core.employees set preferred_name = 'HistoryPreferred' where id = ${p.employeeId} returning legal_last_name as last`);
    expect((await queries.getJibbleOverview({ search: `HistoryPreferred ${employee.last}`, status: "failed" })).callHistory.total).toBe(110);
    expect((await queries.getJibbleOverview({ search: `HistoryFilter ${employee.last}`, status: "failed" })).callHistory.total).toBe(110);
  });
});

describe("the nightly comparison", () => {
  const yesterday = () => formatInZone(Date.now() - DAY, "America/Phoenix", "yyyy-MM-dd");
  async function workedYesterday(employeeId: string, worked: number) {
    await db.execute(sql`insert into time.attendance_days (employee_id, date, sessions, worked_minutes, break_minutes) values (${employeeId}, ${yesterday()}::date, 1, ${worked}, 30)`);
  }
  const flagsOn = async (employeeId: string) => (await rows<{ flags: string[] }>(sql`select flags from time.attendance_days where employee_id = ${employeeId} and date = ${yesterday()}::date`))[0]?.flags ?? null;

  it("flags days where Jibble and ELEVATE differ by more than 15 minutes, and only for teams that use Jibble", async () => {
    const team = await makeTeam();
    await db.execute(sql`insert into time.clock_rules (team_id, jibble_mirror) values (${team}, true)`);
    const same = await person("CmpSame", { teamId: team });
    const off = await person("CmpOff", { teamId: team });
    const under = await person("CmpUnder", { teamId: team });
    const ghost = await person("CmpGhost", { teamId: team }); // used Jibble, never clocked in ELEVATE
    const none = await person("CmpNone", { teamId: team }); // neither: no row at all
    const outside = await person("CmpOutside", { teamId: await makeTeam() }); // team without the switch
    for (const [p, minutes] of [[same, 480], [off, 480], [under, 480], [outside, 480]] as const) await workedYesterday(p.employeeId, minutes);
    const date = yesterday();
    fake.tracked = [
      { personId: same.jibbleId, date, trackedMinutes: 470 },
      { personId: off.jibbleId, date, trackedMinutes: 380 }, // 100 less
      { personId: under.jibbleId, date, trackedMinutes: 480 },
      { personId: ghost.jibbleId, date, trackedMinutes: 120 },
      { personId: outside.jibbleId, date, trackedMinutes: 10 },
    ];

    const run = await jobs.runJibbleComparison(new Date(), fake);
    expect(run.flagged).toBeGreaterThanOrEqual(2);
    expect(await flagsOn(same.employeeId)).toEqual([]);
    expect(await flagsOn(under.employeeId)).toEqual([]);
    expect(await flagsOn(off.employeeId)).toEqual(["jibble_mismatch"]);
    expect(await flagsOn(ghost.employeeId)).toEqual(["jibble_mismatch"]);
    expect(await flagsOn(none.employeeId)).toBeNull();
    expect(await flagsOn(outside.employeeId)).toEqual([]); // not compared
    expect(await rows(sql`select 1 from time.jibble_daily where employee_id = ${outside.employeeId}`)).toHaveLength(0);
    expect(await rows(sql`select jibble_minutes, elevate_minutes, flagged from time.jibble_daily where employee_id = ${off.employeeId}`)).toEqual([{ jibble_minutes: 380, elevate_minutes: 480, flagged: true }]);

    // The flag is visible to the lead and survives the nightly rebuild; fixing the gap clears it on the next comparison
    const leadPerson = await person("CmpLead", { mapped: false });
    await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${leadPerson.user.id}, 'team_lead')`);
    await db.execute(sql`update core.employees set manager_id = ${leadPerson.employeeId} where id = ${off.employeeId}`);
    as({ ...leadPerson.user, roles: ["team_lead", "employee"] });
    expect((await attendanceQueries.listFlags()).rows.some((r) => r.employeeId === off.employeeId && r.flags.includes("jibble_mismatch"))).toBe(true);
    await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${off.employeeId}, 'clock_in', now() - interval '26 hours'), (${off.employeeId}, 'clock_out', now() - interval '18 hours')`);
    await attendanceJobs.rebuildAttendanceDays();
    expect(await rows(sql`select 1 from time.attendance_days where employee_id = ${off.employeeId} and 'jibble_mismatch' = any(flags)`)).not.toHaveLength(0);

    fake.tracked = fake.tracked.map((t) => (t.personId === off.jibbleId ? { ...t, trackedMinutes: 475 } : t));
    await jobs.runJibbleComparison(new Date(), fake);
    expect(await rows(sql`select 1 from time.attendance_days where employee_id = ${off.employeeId} and 'jibble_mismatch' = any(flags)`)).toHaveLength(0);
  });

  it("compares against worked time plus breaks when breaks are not sent to Jibble", async () => {
    const team = await makeTeam();
    await db.execute(sql`insert into time.clock_rules (team_id, jibble_mirror) values (${team}, true)`);
    const p = await person("CmpBreaks", { teamId: team });
    await workedYesterday(p.employeeId, 450); // plus 30 minutes of breaks
    fake.tracked = [{ personId: p.jibbleId, date: yesterday(), trackedMinutes: 480 }];
    process.env.JIBBLE_BREAK_MODE = "off";
    await jobs.runJibbleComparison(new Date(), fake);
    expect(await flagsOn(p.employeeId)).toEqual([]); // 450 + 30 = 480
    process.env.JIBBLE_BREAK_MODE = "clock";
    await jobs.runJibbleComparison(new Date(), fake);
    expect(await flagsOn(p.employeeId)).toEqual(["jibble_mismatch"]); // 450 vs 480
  });

  it("keeps comparison totals for 35 days and send logs for 90", async () => {
    const p = await person("Purge");
    await db.execute(sql`insert into time.jibble_daily (employee_id, date, jibble_minutes, elevate_minutes, compared_at) values (${p.employeeId}, '2026-01-01', 1, 1, now() - interval '40 days'), (${p.employeeId}, '2026-01-02', 1, 1, now())`);
    const [e] = await rows<{ id: string }>(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'clock_in', now()) returning id`);
    await db.execute(sql`insert into time.jibble_link_log (employee_id, event_id, action, status, created_at) values (${p.employeeId}, ${e.id}, 'In', 'sent', now() - interval '100 days')`);
    const purged = await jobs.purgeJibbleData();
    expect(purged.daily).toBeGreaterThanOrEqual(1);
    expect(purged.logs).toBeGreaterThanOrEqual(1);
    expect(await rows(sql`select 1 from time.jibble_daily where employee_id = ${p.employeeId}`)).toHaveLength(1);
  });
});

// ---- Phase 2.6: hardening ------------------------------------------------------------------------------

async function queuedRows(label: string, steps: string[], opts: { teamId?: string } = {}) {
  const p = await person(label, { teamId: opts.teamId ?? (await makeTeam()) });
  const ids: string[] = [];
  for (let i = 0; i < steps.length; i++) {
    const [e] = await rows<{ id: string }>(sql`insert into time.clock_events (employee_id, type, occurred_at, planned_break_minutes) values (${p.employeeId}, ${i % 2 ? "clock_out" : "clock_in"}, ${iso(HOUR - i * MIN)}, null) returning id`);
    ids.push(e.id);
  }
  for (let i = 0; i < steps.length; i++) {
    await db.execute(sql`insert into time.jibble_link_log (employee_id, event_id, action, created_at, next_attempt_at) values (${p.employeeId}, ${ids.at(i)}, ${steps.at(i)}, now() - (${steps.length - i} * interval '1 second'), now() - interval '1 minute')`);
  }
  return p;
}

describe("the safety lock", () => {
  it("sends only in production, or for named test people, so a copy of the app cannot clock real people", async () => {
    await withMonitoring(async () => {
      const team = await makeTeam();
      await turnOn(hr, team);
      const a = await person("LockA", { teamId: team });
      const b = await person("LockB", { teamId: team });
      delete process.env.ELEVATE_ENV; // a laptop or staging
      as(a.user);
      await attendance.clockIn({});
      expect(await logOf(a.employeeId)).toEqual([expect.objectContaining({ action: "In", status: "skipped", last_error: "not sent: not the production environment" })]);

      process.env.JIBBLE_TEST_PERSON_IDS = `other-id, ${fayJibbleId(b.employeeId)}`; // a named test person is allowed
      as(b.user);
      await attendance.clockIn({});
      expect(await logOf(b.employeeId)).toEqual([expect.objectContaining({ action: "In", status: "queued" })]);

      // Queued before the lock was applied: the sender refuses too
      delete process.env.JIBBLE_TEST_PERSON_IDS;
      const run = await jobs.processMirrorQueue();
      expect(run.skipped).toBeGreaterThanOrEqual(1);
      expect(fake.calls.filter((c) => c.personId === fayJibbleId(b.employeeId))).toHaveLength(0);
      expect((await logOf(b.employeeId))[0]).toMatchObject({ status: "skipped", last_error: "not sent: not the production environment" });
    });
  });
});

describe("the pause switch", () => {
  it("holds everything while paused, drops stale calls on resume, and is HR only", async () => {
    const beforeAudit = await rows(sql`select 1 from ops.audit_log where action in ('jibble.pause', 'jibble.resume') and actor_user_id = ${hr.id}`);
    const fresh = await queuedRows("PauseFresh", ["In"]);
    const old = await queuedRows("PauseOld", ["In"]);
    await db.execute(sql`update time.jibble_link_log set created_at = now() - interval '30 minutes' where employee_id = ${old.employeeId}`);
    as(hr);
    expect(await actions.setJibblePaused({ paused: true })).toEqual({ ok: true, data: { dropped: 0 } });
    expect((await queries.getJibbleOverview()).paused).toBe(true);
    expect(await jobs.processMirrorQueue()).toEqual({ sent: 0, retrying: 0, failed: 0, skipped: 0 });
    expect(fake.calls).toHaveLength(0);
    expect((await logOf(fresh.employeeId))[0].status).toBe("queued"); // still waiting

    const resumed = await actions.setJibblePaused({ paused: false });
    expect(resumed.ok && resumed.data.dropped).toBeGreaterThanOrEqual(1);
    expect((await logOf(old.employeeId))[0]).toMatchObject({ status: "skipped", last_error: "dropped: waited too long while paused" });
    expect((await logOf(fresh.employeeId))[0].status).toBe("sent"); // the recent one went out on resume
    expect(await rows(sql`select 1 from ops.audit_log where action in ('jibble.pause', 'jibble.resume') and actor_user_id = ${hr.id}`)).toHaveLength(beforeAudit.length + 2);

    for (const role of ["team_lead", "recruiter", "executive", "employee"] as RoleSlug[]) {
      as(await makeUser("nopause", [role]));
      expect(await actions.setJibblePaused({ paused: true })).toEqual({ ok: false, error: NO_ACCESS });
    }
  });
});

describe("when Jibble refuses a break", () => {
  it("clocks the person out instead, so screenshots still stop, and clocks them back in when the break ends", async () => {
    const p = await queuedRows("Fallback", ["StartBreak", "EndBreak"]);
    fake.fail = (id, action) => (id === fayJibbleId(p.employeeId) && action === "StartBreak" ? new JibbleError(422, "no break set up for this person in Jibble") : null);
    await jobs.processMirrorQueue();
    expect(fake.calls.filter((c) => c.personId === fayJibbleId(p.employeeId)).map((c) => c.action)).toEqual(["Out", "In"]); // out for the break, in at the end
    expect(await logOf(p.employeeId)).toEqual([
      expect.objectContaining({ action: "StartBreak", status: "sent", last_error: "no Jibble break available: clocked out instead" }),
      expect.objectContaining({ action: "EndBreak", status: "sent" }),
    ]);
    expect((await rows<{ fallback: boolean }>(sql`select fallback from time.jibble_link_log where employee_id = ${p.employeeId} order by created_at`)).map((r) => r.fallback)).toEqual([true, true]);
  });

  it("remembers a fallback break across runs, and does not fall back when the failure is Jibble being down", async () => {
    const p = await queuedRows("FallbackLater", ["StartBreak"]);
    fake.fail = (id, action) => (id === fayJibbleId(p.employeeId) && action === "StartBreak" ? new JibbleError(400, "request refused") : null);
    await jobs.processMirrorQueue();
    // The break end arrives in a later run
    const [e] = await rows<{ id: string }>(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'break_end', now()) returning id`);
    await db.execute(sql`insert into time.jibble_link_log (employee_id, event_id, action) values (${p.employeeId}, ${e.id}, 'EndBreak')`);
    fake.calls = [];
    fake.fail = () => null;
    await jobs.processMirrorQueue();
    expect(fake.calls.map((c) => c.action)).toEqual(["In"]);

    const down = await queuedRows("FallbackDown", ["StartBreak"]);
    fake.calls = [];
    fake.fail = (id) => (id === fayJibbleId(down.employeeId) ? new JibbleError(503, "request refused") : null);
    await jobs.processMirrorQueue();
    expect(fake.calls).toHaveLength(0); // retried later, not clocked out
    expect((await logOf(down.employeeId))[0]).toMatchObject({ status: "queued", attempts: 1 });
  });
});

describe("retries are careful", () => {
  it("looks at Jibble before a retry, so a call that already went through is not sent twice", async () => {
    const p = await queuedRows("Careful", ["In"]);
    const jid = fayJibbleId(p.employeeId);
    await db.execute(sql`update time.jibble_link_log set attempts = 1 where employee_id = ${p.employeeId}`);
    fake.states.set(jid, "in"); // the first try worked, we just never heard back
    await jobs.processMirrorQueue();
    expect(fake.calls.filter((c) => c.personId === jid)).toHaveLength(0);
    expect((await logOf(p.employeeId))[0]).toMatchObject({ status: "sent", last_error: "already in that state (checked)" });

    const q = await queuedRows("CarefulNot", ["In"]);
    await db.execute(sql`update time.jibble_link_log set attempts = 1 where employee_id = ${q.employeeId}`);
    fake.states.set(fayJibbleId(q.employeeId), "out"); // it did not go through: send it
    await jobs.processMirrorQueue();
    expect(fake.calls.filter((c) => c.personId === fayJibbleId(q.employeeId)).map((c) => c.action)).toEqual(["In"]);

    const r = await queuedRows("CarefulUnknown", ["In"]);
    await db.execute(sql`update time.jibble_link_log set attempts = 1 where employee_id = ${r.employeeId}`);
    fake.stateFails = true; // cannot establish whether the previous call went through
    await jobs.processMirrorQueue();
    expect(fake.calls.filter((c) => c.personId === fayJibbleId(r.employeeId))).toHaveLength(0);
    expect((await logOf(r.employeeId))[0]).toMatchObject({ status: "queued", attempts: 2 });
  });

  it("waits as long as Jibble asks when it says to slow down", async () => {
    const p = await queuedRows("SlowDown", ["In"]);
    fake.fail = (id) => (id === fayJibbleId(p.employeeId) ? new JibbleError(429, "slow down", null, 20 * MIN) : null);
    const start = new Date(Date.now() + 10_000); // same: allow for a database clock that runs slightly fast
    await jobs.processMirrorQueue(start);
    const [row] = await rows<{ next: Date }>(sql`select next_attempt_at as next from time.jibble_link_log where employee_id = ${p.employeeId}`);
    expect(new Date(row.next).getTime() - start.getTime()).toBeGreaterThanOrEqual(19 * MIN); // longer than the one minute backoff
  });

  it("tells HR about failing calls only once three have failed, and then only once in six hours", async () => {
    await db.execute(sql`delete from ops.notifications where kind = 'jibble.failing'`);
    await db.execute(sql`delete from time.jibble_link_log where status = 'failed' and created_at > now() - interval '3 hours'`);
    const make = async (label: string) => {
      const p = await queuedRows(label, ["In"]);
      return p;
    };
    const a = await make("FailA");
    const b = await make("FailB");
    const c = await make("FailC");
    fake.fail = (id) => ([a, b, c].some((x) => fayJibbleId(x.employeeId) === id) ? new JibbleError(400, "request refused") : null);
    // The first two failures are not yet a pattern
    await db.execute(sql`update time.jibble_link_log set status = 'skipped' where employee_id = ${c.employeeId}`);
    await jobs.processMirrorQueue();
    expect(await notes(hr.id, "jibble.failing")).toHaveLength(0);
    await db.execute(sql`update time.jibble_link_log set status = 'queued' where employee_id = ${c.employeeId}`);
    await jobs.processMirrorQueue();
    expect(await notes(hr.id, "jibble.failing")).toHaveLength(1);
    const d = await make("FailD");
    fake.fail = () => new JibbleError(400, "request refused");
    await jobs.processMirrorQueue();
    expect(await notes(hr.id, "jibble.failing")).toHaveLength(1); // not again within six hours
    expect(d.employeeId).toBeTruthy();
  });
});

describe("the repair job", () => {
  async function onTeam(label: string, state: { events: [string, number, number | null][] }) {
    const team = await makeTeam();
    await db.execute(sql`insert into time.clock_rules (team_id, jibble_mirror) values (${team}, true)`);
    const p = await person(label, { teamId: team });
    for (const [type, agoMs, planned] of state.events) await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at, planned_break_minutes) values (${p.employeeId}, ${type}, ${iso(agoMs)}, ${planned})`);
    return { ...p, jid: fayJibbleId(p.employeeId) };
  }
  const sent = (jid: string) => fake.calls.filter((c) => c.personId === jid);

  it("clocks Jibble in when ELEVATE says someone is working and Jibble says they are out, and out when it is the other way round", async () => {
    const working = await onTeam("RepWork", { events: [["clock_in", 40 * MIN, null]] });
    const finished = await onTeam("RepDone", { events: [["clock_in", 3 * HOUR, null], ["clock_out", 10 * MIN, null]] });
    const agreed = await onTeam("RepAgree", { events: [["clock_in", 40 * MIN, null]] });
    fake.states.set(working.jid, "out");
    fake.states.set(finished.jid, "in");
    fake.states.set(agreed.jid, "in");
    const run = await jobs.runJibbleRepair();
    expect(run.repaired).toBeGreaterThanOrEqual(2);
    expect(sent(working.jid).map((c) => c.action)).toEqual(["In"]);
    expect(sent(finished.jid).map((c) => c.action)).toEqual(["Out"]);
    expect(sent(agreed.jid)).toHaveLength(0);
    expect(await rows(sql`select 1 from time.jibble_link_log where employee_id = ${working.employeeId} and source = 'repair' and event_id is null and status = 'sent'`)).toHaveLength(1);
    // Not again straight away, even if Jibble still disagrees
    fake.calls = [];
    await jobs.runJibbleRepair();
    expect(sent(working.jid)).toHaveLength(0);
  });

  it("starts a native break in Jibble with the chosen length when ELEVATE says the person is on a break", async () => {
    const onBreak = await onTeam("RepBreak", { events: [["clock_in", 2 * HOUR, null], ["break_start", 30 * MIN, 15]] });
    fake.states.set(onBreak.jid, "in");
    await jobs.runJibbleRepair();
    expect(sent(onBreak.jid)).toEqual([expect.objectContaining({ action: "StartBreak", options: { breakMinutes: 15 } })]);
  });

  it("leaves alone a click from the last minutes, a person with a call still waiting, people who are out, and a Jibble it cannot read", async () => {
    const justNow = await onTeam("RepJust", { events: [["clock_in", MIN, null]] });
    const waiting = await onTeam("RepWait", { events: [["clock_in", 30 * MIN, null]] });
    const out = await onTeam("RepOut", { events: [["clock_in", 5 * HOUR, null], ["clock_out", 4 * HOUR, null]] });
    const unreadable = await onTeam("RepUnread", { events: [["clock_in", 30 * MIN, null]] });
    for (const p of [justNow, waiting, out, unreadable]) fake.states.set(p.jid, "out");
    const [e] = await rows<{ id: string }>(sql`select id from time.clock_events where employee_id = ${waiting.employeeId} limit 1`);
    await db.execute(sql`insert into time.jibble_link_log (employee_id, event_id, action) values (${waiting.employeeId}, ${e.id}, 'In')`);
    fake.states.delete(unreadable.jid); // unknown: no entry in Jibble
    await jobs.runJibbleRepair();
    for (const p of [justNow, waiting, out, unreadable]) expect(sent(p.jid)).toHaveLength(0);
  });

  it("does nothing when paused, in fallback mode, outside production, or when Jibble cannot be read", async () => {
    const p = await onTeam("RepOff", { events: [["clock_in", 40 * MIN, null]] });
    fake.states.set(p.jid, "out");
    fake.stateFails = true;
    expect((await jobs.runJibbleRepair()).repaired).toBe(0);
    fake.stateFails = false;
    process.env.JIBBLE_MIRROR_ENABLED = "false";
    await jobs.runJibbleRepair();
    delete process.env.JIBBLE_MIRROR_ENABLED;
    delete process.env.ELEVATE_ENV;
    await jobs.runJibbleRepair();
    process.env.ELEVATE_ENV = "production";
    as(hr);
    await actions.setJibblePaused({ paused: true });
    await jobs.runJibbleRepair();
    expect(sent(p.jid)).toHaveLength(0);
    await actions.setJibblePaused({ paused: false });
    expect(sent(p.jid).map((c) => c.action)).toEqual(["In"]); // resuming sets Jibble right
  });
});

describe("people who clock in without a Jibble account", () => {
  it("asks HR to check screenshot coverage for unmatched clock calls", async () => {
    await db.execute(sql`delete from ops.notifications where kind = 'jibble.unmatched'`);
    await db.execute(sql`update time.jibble_link_log set created_at = now() - interval '3 days' where status = 'skipped' and last_error = 'no Jibble person matched'`);
    expect((await jobs.runJibbleUnmatchedReport()).people).toBe(0);
    expect(await notes(hr.id, "jibble.unmatched")).toHaveLength(0);

    await withMonitoring(async () => {
      const team = await makeTeam();
      await turnOn(hr, team);
      const lost = await person("NoMatchOne", { teamId: team, mapped: false });
      const lost2 = await person("NoMatchTwo", { teamId: team, mapped: false });
      for (const p of [lost, lost2]) {
        as(p.user);
        await attendance.clockIn({});
      }
    });
    const run = await jobs.runJibbleUnmatchedReport();
    expect(run.people).toBe(2);
    const [n] = await rows<{ title: string; body: string }>(sql`select title, body from ops.notifications where user_id = ${hr.id} and kind = 'jibble.unmatched'`);
    expect(n.title).toContain("2 people clocked in without a Jibble match");
    expect(n.body).toContain("NoMatchOne");
    expect(n.body).toContain("Check screenshot coverage");
  });

  it("flags the day for the lead when screenshots could not run, but not when the only reason was the safety lock", async () => {
    const team = await makeTeam();
    await db.execute(sql`insert into time.clock_rules (team_id, jibble_mirror) values (${team}, true)`);
    const Y = formatInZone(Date.now() - 24 * HOUR, "America/Phoenix", "yyyy-MM-dd");
    const at = (time: string) => new Date(`${Y}T${time}:00-07:00`).toISOString();
    const missed = await person("ShotsMissed", { teamId: team, mapped: false });
    const locked = await person("ShotsLocked", { teamId: team });
    for (const [p, reason] of [[missed, "no Jibble person matched"], [locked, "not sent: not the production environment"]] as const) {
      const [e] = await rows<{ id: string }>(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'clock_in', ${at("09:00")}) returning id`);
      await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, 'clock_out', ${at("17:00")})`);
      await db.execute(sql`insert into time.jibble_link_log (employee_id, event_id, action, status, last_error, created_at) values (${p.employeeId}, ${e.id}, 'In', 'skipped', ${reason}, ${at("09:00:30".slice(0, 5))})`);
    }
    await attendanceJobs.rebuildAttendanceDays();
    const flagsOf = async (id: string) => (await rows<{ flags: string[] }>(sql`select flags from time.attendance_days where employee_id = ${id} and date = ${Y}::date`)).flatMap((r) => r.flags);
    expect(await flagsOf(missed.employeeId)).toContain("no_screenshots");
    expect(await flagsOf(locked.employeeId)).not.toContain("no_screenshots");
  });
});

describe("people who use the ELEVATE Tracker App are not also run in Jibble", () => {
  /** What Jibble was told for this person (other tests leave calls for other people in the fake). */
  const callsFor = (p: { jibbleId: string }) => fake.calls.filter((c) => c.personId === p.jibbleId).map((c) => c.action);
  const connectComputer = (employeeId: string, status: "active" | "revoked" = "active") =>
    db.execute(sql`insert into time.tracker_devices (employee_id, name, os, token_hash, status) values (${employeeId}, 'Work PC', 'windows', ${randomUUID()}, ${status})`);

  it("queues nothing for Jibble when the person has a connected Tracker App computer, but still does for a revoked one", async () => {
    await withMonitoring(async () => {
      const team = await makeTeam();
      expect((await turnOn(hr, team)).ok).toBe(true);
      const withApp = await person("WithApp", { teamId: team });
      await connectComputer(withApp.employeeId);
      as(withApp.user);
      expect((await attendance.clockIn({})).ok).toBe(true);
      expect((await attendance.clockOut()).ok).toBe(true);
      expect(await logOf(withApp.employeeId)).toHaveLength(0);

      const revoked = await person("Revoked", { teamId: team });
      await connectComputer(revoked.employeeId, "revoked");
      as(revoked.user);
      await attendance.clockIn({});
      await attendance.clockOut();
      expect((await logOf(revoked.employeeId)).map((l) => l.action).sort()).toEqual(["In", "Out"]);
    });
  });

  it("still stops Jibble when a computer is connected in the middle of a shift that Jibble was already running", async () => {
    await withMonitoring(async () => {
      const team = await makeTeam();
      await turnOn(hr, team);
      const ana = await person("Mid", { teamId: team });
      as(ana.user);
      await attendance.clockIn({});
      await jobs.processMirrorQueue(new Date()); // Jibble was told to start
      expect(callsFor(ana)).toEqual(["In"]);
      await connectComputer(ana.employeeId); // the app is connected mid-shift
      as(ana.user);
      await attendance.clockOut();
      await jobs.processMirrorQueue(new Date());
      expect(callsFor(ana)).toEqual(["In", "Out"]);
      // and the next shift does not start Jibble again
      await attendance.clockIn({});
      await attendance.clockOut();
      await jobs.processMirrorQueue(new Date());
      expect(callsFor(ana)).toEqual(["In", "Out"]);
    });
  });

  it("does not send a Jibble start that was queued before the computer was connected", async () => {
    await withMonitoring(async () => {
      const team = await makeTeam();
      await turnOn(hr, team);
      const ana = await person("Queued", { teamId: team });
      as(ana.user);
      await attendance.clockIn({});
      expect((await logOf(ana.employeeId)).map((l) => l.action)).toEqual(["In"]); // queued, not yet sent
      await connectComputer(ana.employeeId);
      await jobs.processMirrorQueue(new Date());
      expect(callsFor(ana)).toEqual([]);
    });
  });
});

describe("Jibble is turned off for people on the ELEVATE clock", () => {
  const callsFor = (p: { jibbleId: string }) => fake.calls.filter((c) => c.personId === p.jibbleId).map((c) => c.action);
  const turnOff = (employeeId: string) => db.execute(sql`insert into time.jibble_retirement (employee_id, retired, reason, set_by) values (${employeeId}, true, 'bulk', ${randomUUID()})`);
  /** A person on a team that uses Jibble, with their clock events written straight into the database (older than the repair job's 3-minute wait). */
  async function onTeam(label: string, events: [string, number][]) {
    const team = await makeTeam();
    await db.execute(sql`insert into time.clock_rules (team_id, jibble_mirror) values (${team}, true)`);
    const p = await person(label, { teamId: team });
    for (const [type, agoMs] of events) await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at) values (${p.employeeId}, ${type}, ${iso(agoMs)})`);
    return p;
  }

  it("queues nothing when the person clocks in and out, while a person it is still on for is mirrored as before", async () => {
    await withMonitoring(async () => {
      const team = await makeTeam();
      expect((await turnOn(hr, team)).ok).toBe(true);
      const off = await person("JOff", { teamId: team });
      const still = await person("JStill", { teamId: team });
      await turnOff(off.employeeId);
      for (const p of [off, still]) {
        as(p.user);
        expect((await attendance.clockIn({})).ok).toBe(true);
        expect((await attendance.clockOut()).ok).toBe(true);
      }
      expect(await logOf(off.employeeId)).toHaveLength(0);
      expect((await logOf(still.employeeId)).map((l) => l.action).sort()).toEqual(["In", "Out"]);
    });
  });

  it("does not even mirror a person listed for a self-test once Jibble is off for them", async () => {
    const owner = await person("JSelf");
    await turnOff(owner.employeeId);
    process.env.JIBBLE_SELF_TEST_EMAILS = owner.user.email;
    try {
      as(owner.user);
      await attendance.clockIn({});
      await attendance.clockOut();
      expect(await logOf(owner.employeeId)).toHaveLength(0);
    } finally {
      delete process.env.JIBBLE_SELF_TEST_EMAILS;
    }
  });

  it("drops a call that was queued before Jibble was turned off, and never sends it", async () => {
    await withMonitoring(async () => {
      const team = await makeTeam();
      await turnOn(hr, team);
      const ana = await person("JQueued", { teamId: team });
      as(ana.user);
      await attendance.clockIn({});
      expect((await logOf(ana.employeeId)).map((l) => `${l.action}:${l.status}`)).toEqual(["In:queued"]);
      await turnOff(ana.employeeId);
      await jobs.processMirrorQueue(new Date());
      expect(callsFor(ana)).toEqual([]);
      expect(await logOf(ana.employeeId)).toEqual([expect.objectContaining({ action: "In", status: "skipped", last_error: "not sent: Jibble is turned off for this person" })]);
    });
  });

  it("does not put Jibble back in when the person stopped it by hand, which the repair job still does for everyone else", async () => {
    const off = await onTeam("JRepOff", [["clock_in", 40 * MIN]]);
    const still = await onTeam("JRepOn", [["clock_in", 40 * MIN]]);
    await turnOff(off.employeeId);
    fake.states.set(off.jibbleId, "out");
    fake.states.set(still.jibbleId, "out");
    await jobs.runJibbleRepair();
    expect(callsFor(off)).toEqual([]);
    expect(callsFor(still)).toEqual(["In"]);
  });

  it("stops a timer that ELEVATE had started, once, and never starts one", async () => {
    await withMonitoring(async () => {
      const team = await makeTeam();
      await turnOn(hr, team);
      const ana = await person("JRun", { teamId: team });
      as(ana.user);
      await attendance.clockIn({});
      await jobs.processMirrorQueue(new Date());
      expect(callsFor(ana)).toEqual(["In"]);
      fake.states.set(ana.jibbleId, "in");
      await turnOff(ana.employeeId);
      const first = await watch.runJibbleRetiredWatch();
      expect(first.stopped).toBeGreaterThanOrEqual(1);
      expect(callsFor(ana)).toEqual(["In", "Out"]);
      expect(await rows(sql`select 1 from time.jibble_link_log where employee_id = ${ana.employeeId} and source = 'retire' and action = 'Out' and status = 'sent'`)).toHaveLength(1);
      fake.states.set(ana.jibbleId, "out");
      await watch.runJibbleRetiredWatch();
      expect(callsFor(ana)).toEqual(["In", "Out"]); // nothing more
    });
  });

  it("stops a timer on a break too, and finds one that ELEVATE never started through Jibble's tracked time, then tells HR once with a count only", async () => {
    const onBreak = await person("JBreak");
    const byApp = await person("JApp");
    await turnOff(onBreak.employeeId);
    await turnOff(byApp.employeeId);
    await db.execute(sql`insert into time.jibble_link_log (employee_id, action, status, attempts, sent_at, source) values (${onBreak.employeeId}, 'StartBreak', 'sent', 1, now(), 'event')`);
    fake.states.set(onBreak.jibbleId, "break");
    fake.states.set(byApp.jibbleId, "in");
    fake.tracked = [{ personId: byApp.jibbleId, date: formatInZone(Date.now(), "America/Phoenix", "yyyy-MM-dd"), trackedMinutes: 42 }];
    const run = await watch.runJibbleRetiredWatch();
    expect(run.active).toBeGreaterThanOrEqual(1);
    expect(callsFor(onBreak)).toEqual(["Out"]);
    expect(callsFor(byApp)).toEqual(["Out"]);
    const [note] = await rows<{ body: string }>(sql`select body from ops.notifications where user_id = ${hr.id} and kind = 'jibble.retired_active' order by created_at desc limit 1`);
    expect(note.body).not.toMatch(/JApp|JBreak/); // a count, never a name
  });

  it("does nothing while paused, in fallback mode, outside production, or when Jibble cannot be read", async () => {
    const p = await person("JWatchOff");
    await turnOff(p.employeeId);
    await db.execute(sql`insert into time.jibble_link_log (employee_id, action, status, attempts, sent_at, source) values (${p.employeeId}, 'In', 'sent', 1, now(), 'event')`);
    fake.states.set(p.jibbleId, "in");
    fake.stateFails = true;
    await watch.runJibbleRetiredWatch();
    fake.stateFails = false;
    process.env.JIBBLE_MIRROR_ENABLED = "false";
    await watch.runJibbleRetiredWatch();
    delete process.env.JIBBLE_MIRROR_ENABLED;
    delete process.env.ELEVATE_ENV;
    await watch.runJibbleRetiredWatch();
    process.env.ELEVATE_ENV = "production";
    as(hr);
    await actions.setJibblePaused({ paused: true });
    await watch.runJibbleRetiredWatch();
    expect(callsFor(p)).toEqual([]);
    await actions.setJibblePaused({ paused: false });
  });

  it("is turned on by moving someone to the ELEVATE clock, and back on by moving them to the Jibble clock", async () => {
    const ana = await person("JSwitch");
    as(hr);
    expect((await sourceActions.setClockSource({ employeeId: ana.employeeId, source: "jibble" })).ok).toBe(true);
    expect(await rows(sql`select 1 from time.jibble_retirement where employee_id = ${ana.employeeId}`)).toHaveLength(0); // never had it off
    expect((await sourceActions.setClockSource({ employeeId: ana.employeeId, source: "elevate" })).ok).toBe(true);
    expect((await rows<{ retired: boolean; reason: string }>(sql`select retired, reason from time.jibble_retirement where employee_id = ${ana.employeeId}`))).toEqual([{ retired: true, reason: "switched" }]);
    expect((await sourceActions.setClockSource({ employeeId: ana.employeeId, source: "jibble" })).ok).toBe(true);
    expect((await rows<{ retired: boolean }>(sql`select retired from time.jibble_retirement where employee_id = ${ana.employeeId} order by set_at, id`)).map((r) => r.retired)).toEqual([true, false]);
  });

  it("turns Jibble off for everyone on the ELEVATE clock in one step, leaves people on the Jibble clock alone, and is HR only", async () => {
    const a = await person("JBulkA");
    const b = await person("JBulkB");
    const onJibble = await person("JBulkJ");
    as(hr);
    await sourceActions.setClockSource({ employeeId: onJibble.employeeId, source: "jibble" });
    const result = await sourceActions.retireJibbleForMany({});
    expect(result.ok).toBe(true);
    const off = async (id: string) => (await rows(sql`select 1 from time.jibble_retirement where employee_id = ${id} and retired`)).length;
    expect(await off(a.employeeId)).toBe(1);
    expect(await off(b.employeeId)).toBe(1);
    expect(await off(onJibble.employeeId)).toBe(0);
    // asking again changes nobody
    expect(await sourceActions.retireJibbleForMany({})).toEqual({ ok: true, data: { retired: 0 } });
    // an employee cannot
    as(a.user);
    expect(await sourceActions.retireJibbleForMany({})).toEqual({ ok: false, error: NO_ACCESS });
  });

  it("cannot be edited or removed once recorded", async () => {
    const ana = await person("JAppend");
    await turnOff(ana.employeeId);
    await expect(db.execute(sql`update time.jibble_retirement set retired = false where employee_id = ${ana.employeeId}`)).rejects.toThrow();
    await expect(db.execute(sql`delete from time.jibble_retirement where employee_id = ${ana.employeeId}`)).rejects.toThrow();
  });
});

describe("cleaning up after Jibble was turned off", () => {
  const cleanupActions = Promise.resolve(import("@/modules/jibble/cleanup-actions"));
  const cleanupQueries = import("@/modules/jibble/cleanup-queries");
  const turnOff = (employeeId: string, ageMs = 0) => db.execute(sql`insert into time.jibble_retirement (employee_id, retired, reason, set_by, set_at) values (${employeeId}, true, 'switched', ${randomUUID()}, ${iso(ageMs)})`);

  it("lists Jibble time from after the switch, a long open session and Jibble flags, and nothing for people with none", async () => {
    const dirty = await person("CleanDirty");
    const tidy = await person("CleanTidy");
    await turnOff(dirty.employeeId, 2 * HOUR);
    await turnOff(tidy.employeeId, 2 * HOUR);
    await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at, source, jibble_entry_id) values (${dirty.employeeId}, 'clock_in', ${iso(30 * HOUR)}, 'jibble', ${`cl-${randomUUID()}`})`);
    await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at, source, jibble_entry_id) values (${dirty.employeeId}, 'clock_in', ${iso(HOUR)}, 'jibble', ${`cl-${randomUUID()}`})`);
    as(hr);
    const { people } = await (await cleanupQueries).getJibbleCleanup();
    const row = people.find((p) => p.employeeId === dirty.employeeId);
    expect(row?.jibbleEventsAfter).toBe(1); // only the one dated after the switch
    expect(row?.stuckSince).not.toBeNull();
    expect(people.find((p) => p.employeeId === tidy.employeeId)).toBeUndefined();
  });

  it("voids Jibble time after the switch with a reason, keeps the records, audits counts only, and is HR only", async () => {
    const ana = await person("CleanVoid");
    await turnOff(ana.employeeId, 2 * HOUR);
    const [{ id: eventId }] = await rows<{ id: string }>(sql`insert into time.clock_events (employee_id, type, occurred_at, source, jibble_entry_id) values (${ana.employeeId}, 'clock_in', ${iso(HOUR)}, 'jibble', ${`cl-${randomUUID()}`}) returning id`);
    as(await makeUser("CleanNo", ["employee"]));
    expect(await (await cleanupActions).voidJibbleTimeAfterSwitch({ employeeIds: [ana.employeeId], reason: "Jibble time after the switch" })).toEqual({ ok: false, error: NO_ACCESS });
    as(hr);
    expect((await (await cleanupActions).voidJibbleTimeAfterSwitch({ employeeIds: [ana.employeeId], reason: "no" })).ok).toBe(false); // reason too short
    const result = await (await cleanupActions).voidJibbleTimeAfterSwitch({ employeeIds: [ana.employeeId], reason: "Jibble time after the switch" });
    expect(result).toEqual({ ok: true, data: { voided: 1, people: 1 } });
    expect(await rows(sql`select 1 from time.clock_event_voids where event_id = ${eventId}`)).toHaveLength(1);
    expect(await rows(sql`select 1 from time.clock_events where id = ${eventId}`)).toHaveLength(1); // never deleted
    expect(await rows(sql`select 1 from time.v_clock_events where id = ${eventId}`)).toHaveLength(0);
    expect((await rows<{ metadata: { count: number } }>(sql`select metadata from ops.audit_log where action = 'jibble.cleanup_void' and target_id = ${ana.employeeId}`))[0].metadata.count).toBe(1);
    // again: nothing left to void
    expect(await (await cleanupActions).voidJibbleTimeAfterSwitch({ employeeIds: [ana.employeeId], reason: "Jibble time after the switch" })).toEqual({ ok: true, data: { voided: 0, people: 0 } });
  });

  it("never voids Jibble time for someone on the Jibble clock, or from before the switch", async () => {
    const onJibble = await person("CleanOnJibble");
    await turnOff(onJibble.employeeId, 2 * HOUR);
    await db.execute(sql`insert into time.clock_source (employee_id, source, set_by) values (${onJibble.employeeId}, 'jibble', ${hr.id})`);
    await db.execute(sql`insert into time.clock_events (employee_id, type, occurred_at, source, jibble_entry_id) values (${onJibble.employeeId}, 'clock_in', ${iso(HOUR)}, 'jibble', ${`cl-${randomUUID()}`})`);
    as(hr);
    expect(await (await cleanupActions).voidJibbleTimeAfterSwitch({ employeeIds: [onJibble.employeeId], reason: "Jibble time after the switch" })).toEqual({ ok: true, data: { voided: 0, people: 0 } });
  });

  it("closes open Jibble issues for people Jibble is off for and leaves everyone else's alone", async () => {
    const off = await person("CleanFlagOff");
    const on = await person("CleanFlagOn");
    await turnOff(off.employeeId);
    for (const p of [off, on]) await db.execute(sql`insert into time.jibble_mismatches (employee_id, kind, family, first_seen_at, last_seen_at) values (${p.employeeId}, 'working_jibble_out', 'working', now(), now())`);
    as(hr);
    const result = await (await cleanupActions).clearJibbleLeftovers({});
    expect(result.ok).toBe(true);
    expect(await rows(sql`select 1 from time.jibble_mismatches where employee_id = ${off.employeeId} and resolved_at is null`)).toHaveLength(0);
    expect(await rows(sql`select 1 from time.jibble_mismatches where employee_id = ${on.employeeId} and resolved_at is null`)).toHaveLength(1);
  });

  it("ticks the phase-out checklist only for people Jibble is off for, audits it, and tells the person when they are moved", async () => {
    const ana = await person("CleanList");
    as(hr);
    expect((await sourceActions.setJibbleChecklist({ employeeId: ana.employeeId, step: "removed", done: true })).ok).toBe(false); // not turned off yet
    expect((await sourceActions.setClockSource({ employeeId: ana.employeeId, source: "jibble" })).ok).toBe(true);
    expect((await sourceActions.setClockSource({ employeeId: ana.employeeId, source: "elevate" })).ok).toBe(true);
    const [note] = await rows<{ title: string; body: string }>(sql`select title, body from ops.notifications where user_id = ${ana.user.id} and kind = 'clock_source.changed' order by created_at desc limit 1`);
    expect(note.body).toMatch(/uninstall the Jibble app/);
    expect((await sourceActions.setJibbleChecklist({ employeeId: ana.employeeId, step: "removed", done: true })).ok).toBe(true);
    expect((await sourceActions.setJibbleChecklist({ employeeId: ana.employeeId, step: "app", done: true })).ok).toBe(true);
    const [list] = await rows<{ removed_in_jibble_at: Date | null; app_removed_at: Date | null }>(sql`select removed_in_jibble_at, app_removed_at from time.jibble_checklist where employee_id = ${ana.employeeId}`);
    expect(list.removed_in_jibble_at).not.toBeNull();
    expect(list.app_removed_at).not.toBeNull();
    expect((await sourceActions.setJibbleChecklist({ employeeId: ana.employeeId, step: "app", done: false })).ok).toBe(true);
    expect((await rows<{ app_removed_at: Date | null }>(sql`select app_removed_at from time.jibble_checklist where employee_id = ${ana.employeeId}`))[0].app_removed_at).toBeNull();
    expect(await rows(sql`select 1 from ops.audit_log where action = 'jibble.checklist' and target_id = ${ana.employeeId}`)).toHaveLength(3);
  });
});
