import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROLE_SLUGS, type RoleSlug } from "@/lib/roles";

// Cards as each of the six roles, database mocked to throw. Changing cards is for staff; every role may open and tick a card it is
// assigned to (membership and assignment are covered on a real database).

const currentUser = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => currentUser.value) }));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get: () => { throw new Error("database touched"); } }) }));
vi.mock("@/modules/audit/write", () => ({ writeAudit: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ allowRequest: vi.fn(async () => true) }));

const cards = await import("@/modules/projects/card-actions");
const queries = await import("@/modules/projects/card-queries");
const comments = await import("@/modules/projects/comment-actions");
const files = await import("@/modules/projects/file-actions");
const link = await import("@/modules/projects/ticket-link-actions");

const NO_ACCESS = "You do not have access to do that.";
const STAFF: RoleSlug[] = ["super_admin", "hr_admin", "team_lead", "recruiter", "executive"];
const ID = "11111111-1111-4111-8111-111111111111";
const as = (role: RoleSlug) => {
  currentUser.value = { id: "33333333-3333-4333-8333-333333333333", email: "actor@example.com", roles: [role] };
};
type Result = { ok: boolean; error?: string };
const queryOutcome = (call: () => Promise<unknown>) => call().then(() => "allowed", (e: Error) => e.name);

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

const staffOnly: (() => Promise<Result>)[] = [
  () => cards.createCard({ boardId: ID, columnId: ID, title: "A card" }),
  () => cards.updateCard({ cardId: ID, priority: "low" }),
  () => cards.moveCard({ cardId: ID, columnId: ID, beforeCardId: null }),
  () => cards.setAssignees({ cardId: ID, userIds: [] }),
  () => cards.addItem({ cardId: ID, text: "One" }),
  () => cards.removeItem({ itemId: ID }),
  () => cards.archiveCard({ cardId: ID }),
  () => cards.restoreCard({ cardId: ID }),
  () => link.createCardFromTicket({ ticketId: ID, boardId: ID, columnId: ID, title: "Follow up" }),
  () => files.requestCardUpload({ cardId: ID, name: "a.pdf", mime: "application/pdf", size: 10 }),
  () => files.finalizeCardUpload({ fileId: ID }),
  () => files.openCardFile({ fileId: ID }),
  () => files.removeCardFile({ fileId: ID }),
];
const assigneeToo: (() => Promise<Result>)[] = [
  () => cards.tickItem({ itemId: ID, done: true }),
  () => comments.addComment({ cardId: ID, body: "Hello" }),
  () => comments.editComment({ commentId: ID, body: "Hello" }),
  () => comments.removeComment({ commentId: ID }),
  () => comments.setWatching({ cardId: ID, watching: true }),
];

describe("card actions, every role", () => {
  for (const role of ROLE_SLUGS) {
    const staff = STAFF.includes(role);
    it(`${role}: ${staff ? "may" : "may not"} change cards; may open and tick an assigned one`, async () => {
      as(role);
      for (const call of staffOnly) {
        const result = await call();
        if (staff) expect(result.error).not.toBe(NO_ACCESS);
        else expect(result).toEqual({ ok: false, error: NO_ACCESS });
      }
      for (const call of assigneeToo) expect((await call()).error).not.toBe(NO_ACCESS);
      for (const call of [() => queries.getCard(ID), () => queries.listMyTasks()]) expect(await queryOutcome(call)).not.toBe("ForbiddenError");
      for (const call of [() => queries.getBoard(ID), () => queries.listBoardCards({ boardId: ID }), () => queries.getCalendar({ boardId: ID, month: "2026-12" }), () => queries.getTimeline({ boardId: ID, from: "2026-11-29", zoom: "weeks" })]) {
        const outcome = await queryOutcome(call);
        if (staff) expect(outcome).not.toBe("ForbiddenError");
        else expect(outcome).toBe("ForbiddenError");
      }
    });
  }

  it("gives a client guest nothing", async () => {
    currentUser.value = { id: "33333333-3333-4333-8333-333333333333", email: "guest@example.com", roles: [], isGuest: true };
    for (const call of [...staffOnly, ...assigneeToo]) expect(await call()).toEqual({ ok: false, error: NO_ACCESS });
    for (const call of [() => queries.getCard(ID), () => queries.listMyTasks()]) expect(await queryOutcome(call)).toBe("ForbiddenError");
  });
});
