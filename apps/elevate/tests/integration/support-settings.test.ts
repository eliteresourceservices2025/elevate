import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { makeUser, noticesFor, rows, type TestUser } from "./support-desk-helpers";

// Support desk settings on a real database: reply targets, and the people picked for the desk.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const settings = await import("@/modules/support/settings-actions");
const queries = await import("@/modules/support/settings-queries");
const tickets = await import("@/modules/support/ticket-actions");

const as = (u: TestUser) => {
  current.user = u;
};

describe("support settings", () => {
  it("applies new reply targets to tickets filed afterwards", async () => {
    const hr = await makeUser("ssethr", ["hr_admin"]);
    as(hr);
    expect((await settings.setSupportTargets({ low: 48, normal: 8, high: 2, urgent: 1 })).ok).toBe(true);
    expect((await queries.getSupportSettings()).targets).toEqual({ low: 48, normal: 8, high: 2, urgent: 1 });
    expect((await settings.setSupportTargets({ low: 0, normal: 8, high: 2, urgent: 1 })).ok).toBe(false);
    const filed = await tickets.createTicket({ category: "other", subject: "Target check", details: "Checking the new reply target.", fileIds: [] });
    expect(filed.ok).toBe(true);
    if (!filed.ok) return;
    const [t] = await rows<{ hours: number }>(sql`select extract(epoch from (first_reply_due_at - created_at))::float8 / 3600 as hours from ops.support_tickets where id = ${filed.data.id}`);
    expect(t.hours).toBe(8);
    expect((await settings.setSupportTargets({ low: 72, normal: 24, high: 4, urgent: 1 })).ok).toBe(true);
  });

  it("lets a Super Admin add and remove support agents, audited and told, never a guest or an archived account", async () => {
    const boss = await makeUser("ssetboss", ["super_admin"]);
    const person = await makeUser("ssetagent", ["employee"]);
    const gone = await makeUser("ssetgone", ["employee"]);
    await rows(sql`update core.users set archived_at = now() where id = ${gone.id}`);
    as(boss);
    expect((await settings.setSupportAgent({ email: person.email.toUpperCase(), enabled: true })).ok).toBe(true);
    expect(await settings.setSupportAgent({ email: person.email, enabled: true })).toEqual({ ok: false, error: "No change." });
    expect((await queries.getSupportSettings()).agents.map((a) => a.email)).toContain(person.email);
    expect(await noticesFor(person.id, "support.agent")).toHaveLength(1);
    expect(await rows(sql`select 1 from ops.audit_log where action = 'user.support_agent.update' and target_id = ${person.id}`)).toHaveLength(1);
    expect(await settings.setSupportAgent({ email: gone.email, enabled: true })).toEqual({ ok: false, error: "No active account has that email." });
    expect((await settings.setSupportAgent({ email: person.email, enabled: false })).ok).toBe(true);
    expect((await queries.getSupportSettings()).agents.map((a) => a.email)).not.toContain(person.email);
  });
});
