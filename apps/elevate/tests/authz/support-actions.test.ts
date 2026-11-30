import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROLE_SLUGS, type RoleSlug } from "@/lib/roles";

// The Support desk as each of the six roles, database mocked to throw: a role without access is refused before anything touches data.

const currentUser = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => currentUser.value) }));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get: () => { throw new Error("database touched"); } }) }));
vi.mock("@/modules/audit/write", () => ({ writeAudit: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ allowRequest: vi.fn(async () => true) }));

const tickets = await import("@/modules/support/ticket-actions");
const desk = await import("@/modules/support/ticket-queries");
const settings = await import("@/modules/support/settings-actions");
const { hiddenNavFor } = await import("@/lib/nav-access");

const NO_ACCESS = "You do not have access to do that.";
const HR: RoleSlug[] = ["super_admin", "hr_admin"];
const as = (role: RoleSlug) => {
  currentUser.value = { id: "33333333-3333-4333-8333-333333333333", email: "actor@example.com", roles: [role] };
};

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

describe("support actions, every role", () => {
  for (const role of ROLE_SLUGS) {
    it(`${role}: may file a ticket and upload a screenshot`, async () => {
      as(role);
      for (const result of [
        await tickets.createTicket({ category: "other", subject: "A question", details: "A fine long question about ELEVATE.", fileIds: [] }),
        await tickets.requestTicketUpload({ mime: "image/png", size: 100 }),
      ]) expect(result.ok === false && result.error).not.toBe(NO_ACCESS);
    });
  }
});

// Who has a queue at all, by role alone (the support agent flag and the lead's own people are covered on a real database).
describe("support desk queue, every role", () => {
  for (const role of ROLE_SLUGS) {
    const queue = ["super_admin", "hr_admin", "team_lead"].includes(role);
    it(`${role}: ${queue ? "has" : "has no"} desk queue`, async () => {
      as(role);
      for (const call of [() => desk.listDesk({ view: "open" }), () => desk.countDesk()]) {
        const outcome = await call().then(() => null, (e: Error) => e.name);
        if (queue) expect(outcome).not.toBe("ForbiddenError");
        else expect(outcome).toBe("ForbiddenError");
      }
    });
  }
});

describe("support settings, every role", () => {
  for (const role of ROLE_SLUGS) {
    const targets = HR.includes(role);
    const agents = role === "super_admin";
    it(`${role}: targets ${targets ? "allowed" : "refused"}, picking agents ${agents ? "allowed" : "refused"}`, async () => {
      as(role);
      for (const [result, allowed] of [
        [await settings.setSupportTargets({ low: 72, normal: 24, high: 4, urgent: 1 }), targets],
        [await settings.setSupportAgent({ email: "someone@example.com", enabled: true }), agents],
      ] as const) {
        if (allowed) expect(result.ok === false && result.error).not.toBe(NO_ACCESS);
        else expect(result).toEqual({ ok: false, error: NO_ACCESS });
      }
    });
  }
});

describe("the Support desk menu item", () => {
  const user = (roles: RoleSlug[], isSupportAgent = false) => ({ id: "u", roles, isSupportAgent });
  it("shows for leads, HR and flagged agents only", () => {
    expect(hiddenNavFor(user(["employee"]))).toContain("/support-desk");
    expect(hiddenNavFor(user(["recruiter", "employee"]))).toContain("/support-desk");
    expect(hiddenNavFor(user(["employee"]))).not.toContain("/support");
    for (const u of [user(["team_lead", "employee"]), user(["hr_admin"]), user(["employee"], true)]) expect(hiddenNavFor(u)).not.toContain("/support-desk");
  });
});
