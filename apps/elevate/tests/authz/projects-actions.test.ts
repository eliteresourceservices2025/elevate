import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROLE_SLUGS, type RoleSlug } from "@/lib/roles";

// Boards as each of the six roles, database mocked to throw: a role without access is refused before anything touches data, and a role
// with access gets past the role check (membership is covered on a real database).

const currentUser = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => currentUser.value) }));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get: () => { throw new Error("database touched"); } }) }));
vi.mock("@/modules/audit/write", () => ({ writeAudit: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ allowRequest: vi.fn(async () => true) }));

const boards = await import("@/modules/projects/board-actions");
const boardQueries = await import("@/modules/projects/board-queries");
const { hiddenNavFor } = await import("@/lib/nav-access");

const NO_ACCESS = "You do not have access to do that.";
const STAFF: RoleSlug[] = ["super_admin", "hr_admin", "team_lead", "recruiter", "executive"];
const HR: RoleSlug[] = ["super_admin", "hr_admin"];
const ID = "11111111-1111-4111-8111-111111111111";
const as = (role: RoleSlug) => {
  currentUser.value = { id: "33333333-3333-4333-8333-333333333333", email: "actor@example.com", roles: [role] };
};
type Result = { ok: boolean; error?: string };

/** Allowed means anything but the access message (the mocked database then fails, which is fine). */
async function expectAccess(calls: (() => Promise<Result>)[], allowed: boolean) {
  for (const call of calls) {
    const result = await call();
    if (allowed) expect(result.error).not.toBe(NO_ACCESS);
    else expect(result).toEqual({ ok: false, error: NO_ACCESS });
  }
}
const queryOutcome = (call: () => Promise<unknown>) => call().then(() => "allowed", (e: Error) => e.name);

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

const staffActions: (() => Promise<Result>)[] = [
  () => boards.createBoard({ name: "A board", description: "" }),
  () => boards.updateBoard({ boardId: ID, name: "A board", description: "" }),
  () => boards.setMember({ boardId: ID, userId: ID, role: "viewer" }),
  () => boards.removeMember({ boardId: ID, userId: ID }),
  () => boards.addColumn({ boardId: ID, name: "Waiting" }),
  () => boards.renameColumn({ columnId: ID, name: "Waiting" }),
  () => boards.moveColumn({ columnId: ID, beforeColumnId: null }),
  () => boards.setColumnDone({ columnId: ID, isDone: true }),
  () => boards.archiveColumn({ columnId: ID }),
  () => boards.addLabel({ boardId: ID, name: "Hiring", tone: "info" }),
  () => boards.updateLabel({ labelId: ID, name: "Hiring", tone: "info" }),
  () => boards.archiveLabel({ labelId: ID }),
  () => boards.archiveBoard({ boardId: ID }),
  () => boards.restoreBoard({ boardId: ID }),
  () => boards.transferOwnership({ boardId: ID, userId: ID }),
  () => boards.pollBoard({ boardId: ID }),
];

describe("board actions, every role", () => {
  for (const role of ROLE_SLUGS) {
    const staff = STAFF.includes(role);
    it(`${role}: ${staff ? "may use" : "is kept out of"} boards`, async () => {
      as(role);
      await expectAccess(staffActions, staff);
      for (const call of [() => boardQueries.listMyBoards({ archived: false }), () => boardQueries.getBoardSettings(ID), () => boardQueries.boardVersion(ID)]) {
        const outcome = await queryOutcome(call);
        if (staff) expect(outcome).not.toBe("ForbiddenError");
        else expect(outcome).toBe("ForbiddenError");
      }
    });

    const manages = HR.includes(role);
    it(`${role}: ${manages ? "may" : "may not"} list every board and join one`, async () => {
      as(role);
      await expectAccess([() => boards.joinBoard({ boardId: ID })], manages);
      const outcome = await queryOutcome(() => boardQueries.listAllBoards({ archived: false }));
      if (manages) expect(outcome).not.toBe("ForbiddenError");
      else expect(outcome).toBe("ForbiddenError");
    });
  }

  it("gives a client guest nothing", async () => {
    currentUser.value = { id: "33333333-3333-4333-8333-333333333333", email: "guest@example.com", roles: [], isGuest: true };
    await expectAccess(staffActions, false);
    await expectAccess([() => boards.joinBoard({ boardId: ID })], false);
  });
});

describe("the Projects menu item", () => {
  it("shows for staff only", () => {
    expect(hiddenNavFor({ id: "u", roles: ["employee"] })).toContain("/projects");
    for (const role of STAFF) expect(hiddenNavFor({ id: "u", roles: [role, "employee"] })).not.toContain("/projects");
  });
});
