import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROLE_SLUGS, type RoleSlug } from "@/lib/roles";

// Board templates as each of the six roles, database mocked to throw. HR and Super Admin save and manage them; every staff role may list
// them; a contractor/VA gets nothing. Being on the board that is saved is covered on a real database.

const currentUser = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => currentUser.value) }));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get: () => { throw new Error("database touched"); } }) }));
vi.mock("@/modules/audit/write", () => ({ writeAudit: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const actions = await import("@/modules/projects/template-actions");
const queries = await import("@/modules/projects/template-queries");

const NO_ACCESS = "You do not have access to do that.";
const STAFF: RoleSlug[] = ["super_admin", "hr_admin", "team_lead", "recruiter", "executive"];
const MANAGERS: RoleSlug[] = ["super_admin", "hr_admin"];
const ID = "11111111-1111-4111-8111-111111111111";
const as = (role: RoleSlug) => {
  currentUser.value = { id: "33333333-3333-4333-8333-333333333333", email: "actor@example.com", roles: [role] };
};
const outcome = (call: () => Promise<unknown>) => call().then((r) => JSON.stringify(r), (e: Error) => e.name);

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

const manage = [
  () => actions.saveBoardAsTemplate({ boardId: ID, name: "Monthly", description: "", dateLabel: "Day", keyDate: "2026-12-01", version: 1 }),
  () => actions.updateTemplate({ templateId: ID, name: "Monthly", description: "", dateLabel: "Day" }),
  () => actions.archiveTemplate({ templateId: ID }),
  () => actions.restoreTemplate({ templateId: ID }),
  () => actions.previewTemplateFromBoard({ boardId: ID, keyDate: "2026-12-01" }),
];

describe("template actions, every role", () => {
  for (const role of ROLE_SLUGS) {
    const manages = MANAGERS.includes(role);
    it(`${role}: ${manages ? "may" : "may not"} save and manage; ${STAFF.includes(role) ? "may" : "may not"} list`, async () => {
      as(role);
      for (const call of manage) {
        const result = await call();
        if (manages) expect(result).not.toEqual({ ok: false, error: NO_ACCESS });
        else expect(result).toEqual({ ok: false, error: NO_ACCESS });
      }
      const managed = await outcome(() => queries.listManagedTemplates({ archived: false }));
      if (manages) expect(managed).not.toBe("ForbiddenError");
      else expect(managed).toBe("ForbiddenError");
      const builtins = await outcome(() => queries.listBuiltinTemplates());
      if (manages) expect(builtins).not.toBe("ForbiddenError");
      else expect(builtins).toBe("ForbiddenError");
      for (const call of [() => queries.listTemplates(), () => queries.templateToday()]) {
        const listed = await outcome(call);
        if (STAFF.includes(role)) expect(listed).not.toBe("ForbiddenError");
        else expect(listed).toBe("ForbiddenError");
      }
    });
  }

  it("gives a client guest nothing", async () => {
    currentUser.value = { id: "33333333-3333-4333-8333-333333333333", email: "guest@example.com", roles: [], isGuest: true };
    for (const call of manage) expect(await call()).toEqual({ ok: false, error: NO_ACCESS });
    for (const call of [() => queries.listTemplates(), () => queries.listManagedTemplates({ archived: false })]) expect(await outcome(call)).toBe("ForbiddenError");
  });
});
