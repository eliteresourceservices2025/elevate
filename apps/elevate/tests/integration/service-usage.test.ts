import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

// Real-database tests for Settings > Service usage: our own counts, typed figures, limits, who may read or change, and the monthly snapshot.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.stubEnv("EMAIL_PROVIDER", "resend");

const { db } = await import("@/lib/db");
const usage = await import("@/modules/service-usage/service");
const { bumpCounter, countEmailSent, countGifSearch } = await import("@/modules/service-usage/collectors");

const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
let counter = 0;
async function makeUser(): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  const email = `u${Date.now().toString(36)}${counter++}@example.com`;
  await db.execute(sql`insert into core.users (id, email) values (${id}, ${email})`);
  return { id, email };
}
const metric = (view: Awaited<ReturnType<typeof usage.getServiceUsageView>>, service: string, key: string) => view.services.find((s) => s.key === service)!.metrics.find((m) => m.key === key)!;

describe("service usage view", () => {
  it("Super Admin and Executive read it; nobody else", async () => {
    current.user = { id: randomUUID(), email: "s@example.com", roles: ["super_admin"] };
    expect((await usage.getServiceUsageView()).canManage).toBe(true);
    current.user = { id: randomUUID(), email: "x@example.com", roles: ["executive"] };
    expect((await usage.getServiceUsageView()).canManage).toBe(false);
    for (const role of ["hr_admin", "team_lead", "recruiter", "employee"]) {
      current.user = { id: randomUUID(), email: `${role}@example.com`, roles: [role] };
      await expect(usage.getServiceUsageView()).rejects.toThrow("Forbidden");
    }
  });

  it("measures database and file size, counts job runs, and reads the email counts", async () => {
    current.user = { id: randomUUID(), email: "s@example.com", roles: ["super_admin"] };
    const before = metric(await usage.getServiceUsageView(), "inngest", "runs").value ?? 0;
    await bumpCounter("inngest", "runs");
    await bumpCounter("inngest", "runs");
    const view = await usage.getServiceUsageView();
    expect((metric(view, "inngest", "runs").value ?? 0) - before).toBe(2);
    expect(metric(view, "supabase", "db_size").value).toBeGreaterThan(0);
    expect(metric(view, "resend", "emails_month").value).not.toBeNull();
  });

  it("counts each send, with a blind copy as one more, for today and for the month", async () => {
    current.user = { id: randomUUID(), email: "s@example.com", roles: ["super_admin"] };
    const before = await usage.getServiceUsageView();
    await countEmailSent("resend", 1);
    await countEmailSent("resend", 2);
    // A send from earlier this month counts toward the month but not today; one from a past month counts toward neither.
    const firstOfMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    if (new Date().getUTCDate() > 1) await bumpCounter("resend", "emails_sent", { by: 4, period: firstOfMonth.toISOString().slice(0, 10) });
    await bumpCounter("resend", "emails_sent", { by: 50, period: new Date(Date.now() - 70 * 24 * 3600 * 1000).toISOString().slice(0, 10) });
    const after = await usage.getServiceUsageView();
    const earlier = new Date().getUTCDate() > 1 ? 4 : 0;
    expect((metric(after, "resend", "emails_day").value ?? 0) - (metric(before, "resend", "emails_day").value ?? 0)).toBe(3);
    expect((metric(after, "resend", "emails_month").value ?? 0) - (metric(before, "resend", "emails_month").value ?? 0)).toBe(3 + earlier);
  });

  it("a typed figure stands only while it is the larger one; measured growth past it wins", async () => {
    const actor = await makeUser();
    current.user = { ...actor, roles: ["super_admin"] };
    const base = metric(await usage.getServiceUsageView(), "inngest", "runs").value ?? 0;
    await usage.saveManualUsage(actor, { service: "inngest", metric: "runs", value: base + 1000 });
    expect(metric(await usage.getServiceUsageView(), "inngest", "runs").origin).toBe("manual");
    for (let i = 0; i < 3; i++) await bumpCounter("inngest", "runs", { by: 600 });
    const grown = metric(await usage.getServiceUsageView(), "inngest", "runs");
    expect(grown.origin).toBe("counted");
    expect(grown.value).toBe(base + 1800);
  });

  it("a typed figure replaces the measured one for the month, shows who typed it, and is audited", async () => {
    const actor = await makeUser();
    current.user = { ...actor, roles: ["super_admin"] };
    await usage.saveManualUsage(actor, { service: "sentry", metric: "errors", value: 4200 });
    const m = metric(await usage.getServiceUsageView(), "sentry", "errors");
    expect(m.value).toBe(4200);
    expect(m.origin).toBe("manual");
    expect(m.status?.level).toBe("watch");
    expect(m.typedAt).not.toBeNull();
    expect(await rows(sql`select 1 from ops.audit_log where action = 'usage.manual' and actor_user_id = ${actor.id}`)).toHaveLength(1);
    await usage.saveManualUsage(actor, { service: "sentry", metric: "errors", value: 5100 });
    expect(metric(await usage.getServiceUsageView(), "sentry", "errors").status?.level).toBe("over");
  });

  it("an edited limit and warning level change the status and write an audit row with before and after", async () => {
    const actor = await makeUser();
    current.user = { ...actor, roles: ["super_admin"] };
    await usage.saveManualUsage(actor, { service: "vercel", metric: "bandwidth_gb", value: 1 });
    expect(metric(await usage.getServiceUsageView(), "vercel", "bandwidth_gb").status?.level).toBe("ok");
    await usage.saveLimit(actor, { service: "vercel", metric: "bandwidth_gb", limitValue: 1000, warnPercent: 5 + 5 });
    const m = metric(await usage.getServiceUsageView(), "vercel", "bandwidth_gb");
    expect(m.limit).toBe(1000);
    expect(m.warnPercent).toBe(10);
    expect(m.status?.level).toBe("ok");
    await usage.saveLimit(actor, { service: "vercel", metric: "bandwidth_gb", limitValue: 1.2, warnPercent: 80 });
    expect(metric(await usage.getServiceUsageView(), "vercel", "bandwidth_gb").status?.level).toBe("watch");
    expect(await rows(sql`select 1 from ops.audit_log where action = 'usage.limit' and actor_user_id = ${actor.id}`)).toHaveLength(2);
  });

  it("keeps a monthly snapshot of measured figures and shows earlier months as history", async () => {
    current.user = { id: randomUUID(), email: "s@example.com", roles: ["super_admin"] };
    await usage.getServiceUsageView();
    const [snap] = await rows<{ n: number }>(sql`select count(*)::int as n from ops.service_usage_entries where kind = 'snapshot' and service = 'supabase' and metric = 'db_size' and period = date_trunc('month', now() at time zone 'utc')::date`);
    expect(snap.n).toBe(1);
    await db.execute(sql`insert into ops.service_usage_entries (service, metric, period, kind, value) values ('supabase', 'db_size', (date_trunc('month', now() at time zone 'utc') - interval '1 month')::date, 'snapshot', 321)
      on conflict (service, metric, period, kind) do update set value = 321`);
    const m = metric(await usage.getServiceUsageView(), "supabase", "db_size");
    expect(m.history[0]?.value).toBe(321);
  });

  it("counts GIF searches sent to the provider this month", async () => {
    current.user = { id: randomUUID(), email: "s@example.com", roles: ["super_admin"] };
    const before = metric(await usage.getServiceUsageView(), "gifs", "requests").value ?? 0;
    await countGifSearch();
    await countGifSearch();
    expect((metric(await usage.getServiceUsageView(), "gifs", "requests").value ?? 0) - before).toBe(2);
    expect(metric(await usage.getServiceUsageView(), "gifs", "requests").origin).toBe("counted");
  });

  it("counts only active people with a linked Jibble account as Jibble seats", async () => {
    current.user = { id: randomUUID(), email: "s@example.com", roles: ["super_admin"] };
    const before = metric(await usage.getServiceUsageView(), "jibble", "people").value ?? 0;
    const link = async (archived: boolean) => {
      const person = await makeUser();
      const [emp] = await rows<{ id: string }>(sql`insert into core.employees (user_id, legal_first_name, legal_last_name, work_email, status, archived_at) values (${person.id}, 'Test', 'Seat', ${person.email}, 'active', ${archived ? sql`now()` : null}) returning id`);
      await db.execute(sql`insert into time.jibble_people (employee_id, jibble_person_id, matched_by) values (${emp.id}, ${randomUUID()}, 'manual')`);
    };
    await link(false);
    await link(true);
    expect((metric(await usage.getServiceUsageView(), "jibble", "people").value ?? 0) - before).toBe(1);
  });
});
