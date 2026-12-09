import { beforeEach, describe, expect, it, vi } from "vitest";
import { ForbiddenError } from "@/lib/authz";
import { ROLE_SLUGS, type RoleSlug } from "@/lib/roles";

// Runs the service usage actions and the page query as each of the six roles. The database is replaced with a mock that throws if touched, so a
// forbidden role is refused before any query, and an allowed role gets past authorize() (then trips the mock, which shows as a generic error).

const currentUser = vi.hoisted(() => ({ value: null as unknown }));

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => currentUser.value) }));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get: () => { throw new Error("database touched"); } }) }));
vi.mock("@/modules/audit/write", () => ({ writeAudit: vi.fn() }));

const { saveServiceLimit, saveManualUsage } = await import("@/modules/service-usage/actions");
const { getServiceUsageView } = await import("@/modules/service-usage/service");

const NO_ACCESS = "You do not have access to do that.";
const as = (role: RoleSlug) => {
  currentUser.value = { id: "11111111-1111-4111-8111-111111111111", email: "actor@example.com", roles: [role] };
};

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

describe("service usage actions, every role", () => {
  const cases = [
    { name: "saveServiceLimit", call: () => saveServiceLimit({ service: "upstash", metric: "commands", limitValue: 1_000_000, warnPercent: 80 }) },
    { name: "saveManualUsage", call: () => saveManualUsage({ service: "sentry", metric: "errors", value: 100 }) },
  ];
  for (const c of cases) {
    describe(c.name, () => {
      for (const role of ROLE_SLUGS) {
        const allowed = role === "super_admin";
        it(`${role}: ${allowed ? "passes authorize()" : "is refused"}`, async () => {
          as(role);
          const result = await c.call();
          expect(result.ok).toBe(false);
          if (allowed) expect(result.ok === false && result.error).not.toBe(NO_ACCESS);
          else expect(result.ok === false && result.error).toBe(NO_ACCESS);
        });
      }
    });
  }

  it("a Super Admin sending bad numbers is told to check them, before any database use", async () => {
    as("super_admin");
    const result = await saveManualUsage({ service: "nope", metric: "x", value: 1 });
    expect(result).toEqual({ ok: false, error: "Check the numbers and try again." });
  });
});

describe("service usage page query, every role", () => {
  for (const role of ROLE_SLUGS) {
    const allowed = role === "super_admin" || role === "executive";
    it(`${role}: ${allowed ? "passes authorize()" : "is refused"}`, async () => {
      as(role);
      const outcome = await getServiceUsageView().then(
        () => "resolved",
        (e: unknown) => (e instanceof ForbiddenError ? "forbidden" : "other"),
      );
      expect(outcome).toBe(allowed ? "other" : "forbidden");
    });
  }
});
