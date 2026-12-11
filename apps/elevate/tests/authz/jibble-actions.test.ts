import { beforeEach, describe, expect, it, vi } from "vitest";
import { ForbiddenError } from "@/lib/authz";
import { ROLE_SLUGS, type RoleSlug } from "@/lib/roles";

// Jibble link actions and queries run as each of the six roles with the database mocked to throw. Only HR Admin and
// Super Admin pass authorize(); everyone else is refused first. What the actions do after that is covered by
// tests/integration/jibble.test.ts.

const currentUser = vi.hoisted(() => ({ value: null as unknown }));

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => currentUser.value) }));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get: () => { throw new Error("database touched"); } }) }));
vi.mock("@/modules/audit/write", () => ({ writeAudit: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const actions = await import("@/modules/jibble/actions");
const queries = await import("@/modules/jibble/queries");
const sourceActions = await import("@/modules/jibble/clock-source-actions");
const cleanupActions = await import("@/modules/jibble/cleanup-actions");
const cleanupQueries = await import("@/modules/jibble/cleanup-queries");
const sourceQueries = await import("@/modules/jibble/clock-source-queries");

const ID = "11111111-1111-4111-8111-111111111111";
const NO_ACCESS = "You do not have access to do that.";
const HR: RoleSlug[] = ["super_admin", "hr_admin"];

const as = (role: RoleSlug) => {
  currentUser.value = { id: "33333333-3333-4333-8333-333333333333", email: "actor@example.com", roles: [role] };
};

const cases: { name: string; call: () => Promise<{ ok: boolean; error?: string }> }[] = [
  { name: "testJibbleConnection", call: () => actions.testJibbleConnection() },
  { name: "syncJibblePeopleNow", call: () => actions.syncJibblePeopleNow() },
  { name: "setJibblePerson", call: () => actions.setJibblePerson({ employeeId: ID, jibblePersonId: ID }) },
  { name: "retryJibbleSend", call: () => actions.retryJibbleSend({ logId: ID }) },
  { name: "setClockSource", call: () => sourceActions.setClockSource({ employeeId: ID, source: "elevate" }) },
  { name: "retireJibbleForMany", call: () => sourceActions.retireJibbleForMany({}) },
  { name: "setJibbleChecklist", call: () => sourceActions.setJibbleChecklist({ employeeId: ID, step: "removed", done: true }) },
  { name: "voidJibbleTimeAfterSwitch", call: () => cleanupActions.voidJibbleTimeAfterSwitch({ employeeIds: [ID], reason: "Jibble time after the switch" }) },
  { name: "clearJibbleLeftovers", call: () => cleanupActions.clearJibbleLeftovers({}) },
  { name: "setJibbleClockForMany", call: () => sourceActions.setJibbleClockForMany({ employeeIds: [ID] }) },
  { name: "importJibbleHours", call: () => sourceActions.importJibbleHours({ employeeId: ID, days: 3 }) },
  { name: "closeSessionAndUseElevateClock", call: () => sourceActions.closeSessionAndUseElevateClock({ employeeId: ID, closeAt: "2026-11-20T10:00:00.000Z", reason: "Left the timer running" }) },
];

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

describe("Jibble actions, every role", () => {
  for (const c of cases) {
    describe(c.name, () => {
      for (const role of ROLE_SLUGS) {
        const allowed = HR.includes(role);
        it(`${role}: ${allowed ? "passes authorize()" : "is refused"}`, async () => {
          as(role);
          const result = await c.call();
          expect(result.ok).toBe(false);
          if (allowed) expect(result.error).not.toBe(NO_ACCESS);
          else expect(result.error).toBe(NO_ACCESS);
        });
      }
    });
  }
});

describe("Jibble overview queries, every role", () => {
  const reads = [
    ["getJibbleOverview", () => queries.getJibbleOverview()],
    ["getJibbleCleanup", () => cleanupQueries.getJibbleCleanup()],
    ["getClockSourceOverview", () => sourceQueries.getClockSourceOverview()],
  ] as const;
  for (const [name, read] of reads) for (const role of ROLE_SLUGS) {
    const allowed = HR.includes(role);
    it(`${name}, ${role}: ${allowed ? "passes authorize()" : "is refused"}`, async () => {
      as(role);
      const outcome = await read().then(
        () => "resolved",
        (e: unknown) => (e instanceof ForbiddenError ? "forbidden" : "other"),
      );
      expect(outcome).toBe(allowed ? "other" : "forbidden");
    });
  }
});
