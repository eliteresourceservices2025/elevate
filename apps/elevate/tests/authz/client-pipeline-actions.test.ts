import { beforeEach, describe, expect, it, vi } from "vitest";
import { ForbiddenError } from "@/lib/authz";
import { ROLE_SLUGS, type RoleSlug } from "@/lib/roles";

// Runs every client pipeline action and query as each of the six roles. The database is a mock that throws if touched: a forbidden role
// must be refused before it, an allowed role gets past authorize() and then trips the mock.

const currentUser = vi.hoisted(() => ({ value: null as unknown }));

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => currentUser.value) }));
vi.mock("@/lib/db", () => ({
  db: new Proxy({}, { get: () => { throw new Error("database touched"); } }),
}));
vi.mock("@/modules/audit/write", () => ({ writeAudit: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const actions = await import("@/modules/client-pipeline/actions");
const importActions = await import("@/modules/client-pipeline/import/actions");
const queries = await import("@/modules/client-pipeline/queries");
const importQueries = await import("@/modules/client-pipeline/import/queries");
const { EMPTY_FILTERS } = await import("@/modules/client-pipeline/filters");

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NO_ACCESS = "You do not have access to do that.";
const ALLOWED: RoleSlug[] = ["super_admin", "hr_admin", "executive"];

const as = (role: RoleSlug) => {
  currentUser.value = { id: ID, email: "actor@example.com", roles: [role], payrollAccess: null };
};

const prospect = { businessName: "Acme Clinic", contactName: "Ana Cruz", address: "", phone: "", email: "", website: "acme.example", industry: "Healthcare", timeZone: "America/Chicago", notes: "" };
const cases: { name: string; call: () => Promise<{ ok: boolean; error?: string }>; bad: () => Promise<{ ok: boolean; error?: string }> }[] = [
  { name: "createProspect", call: () => actions.createProspect({ ...prospect, firstDeal: { roleTitle: "Medical VA", vaCount: "1" } }), bad: () => actions.createProspect({ businessName: "" }) },
  { name: "updateProspect", call: () => actions.updateProspect({ prospectId: OTHER, ...prospect }), bad: () => actions.updateProspect({ prospectId: "nope", ...prospect }) },
  { name: "archiveProspect", call: () => actions.archiveProspect({ prospectId: OTHER }), bad: () => actions.archiveProspect({ prospectId: "x" }) },
  { name: "createDeal", call: () => actions.createDeal({ prospectId: OTHER, roleTitle: "EA", vaCount: "0.5" }), bad: () => actions.createDeal({ prospectId: OTHER, roleTitle: "EA", vaCount: "3-2" }) },
  { name: "updateDeal", call: () => actions.updateDeal({ dealId: OTHER, roleTitle: "EA", vaCount: "2" }), bad: () => actions.updateDeal({ dealId: OTHER, roleTitle: "", vaCount: "2" }) },
  { name: "setFollowUp", call: () => actions.setFollowUp({ dealId: OTHER, nextFollowUpDate: "2031-01-05" }), bad: () => actions.setFollowUp({ dealId: OTHER, nextFollowUpDate: "05/01/2031" }) },
  { name: "archiveDeal", call: () => actions.archiveDeal({ dealId: OTHER }), bad: () => actions.archiveDeal({}) },
  { name: "changeDealStatus", call: () => actions.changeDealStatus({ dealId: OTHER, status: "placed", employeeIds: [ID], createClient: true }), bad: () => actions.changeDealStatus({ dealId: OTHER, status: "won" }) },
  { name: "removePlacement", call: () => actions.removePlacement({ placementId: OTHER }), bad: () => actions.removePlacement({ placementId: 5 }) },
  { name: "linkProspectClient", call: () => actions.linkProspectClient({ prospectId: OTHER, clientId: ID }), bad: () => actions.linkProspectClient({ prospectId: OTHER, clientId: "nope" }) },
  { name: "createOpeningFromDeal", call: () => actions.createOpeningFromDeal({ dealId: OTHER }), bad: () => actions.createOpeningFromDeal({ dealId: "" }) },
  { name: "applyPipelineImport", call: () => importActions.applyPipelineImport({ batchId: OTHER, fixes: [{ line: 3, vaCount: "2" }] }), bad: () => importActions.applyPipelineImport({ batchId: OTHER, fixes: [{ line: 0 }] }) },
  { name: "discardPipelineImport", call: () => importActions.discardPipelineImport({ batchId: OTHER }), bad: () => importActions.discardPipelineImport({ batchId: "x" }) },
  { name: "undoPipelineImport", call: () => importActions.undoPipelineImport({ batchId: OTHER }), bad: () => importActions.undoPipelineImport({}) },
];

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

describe("client pipeline actions, every role", () => {
  for (const c of cases) {
    describe(c.name, () => {
      for (const role of ROLE_SLUGS) {
        const allowed = ALLOWED.includes(role);
        it(`${role}: ${allowed ? "passes authorize()" : "is refused"}`, async () => {
          as(role);
          const result = await c.call();
          expect(result.ok).toBe(false); // the mocked database always fails the allowed path
          if (allowed) expect(result.error).not.toBe(NO_ACCESS);
          else expect(result.error).toBe(NO_ACCESS);
        });
      }
      it("a bad request from an allowed role is refused before the database", async () => {
        as("executive");
        const bad = await c.bad();
        expect(bad.ok).toBe(false);
        expect(bad.error).not.toBe(NO_ACCESS);
        expect(console.error).not.toHaveBeenCalled();
      });
    });
  }
});

describe("client pipeline queries, every role", () => {
  const reads: { name: string; call: () => Promise<unknown> }[] = [
    { name: "getPipeline", call: () => queries.getPipeline(EMPTY_FILTERS, { page: 1, pageSize: 25 }) },
    { name: "getProspect", call: () => queries.getProspect(OTHER) },
    { name: "getPipelineOptions", call: () => queries.getPipelineOptions() },
    { name: "getImportPage", call: () => importQueries.getImportPage() },
    { name: "getImportPreview", call: () => importQueries.getImportPreview(OTHER) },
  ];
  for (const r of reads) {
    for (const role of ROLE_SLUGS) {
      const allowed = ALLOWED.includes(role);
      it(`${r.name}, ${role}: ${allowed ? "reaches the database" : "is refused"}`, async () => {
        as(role);
        const p = r.call();
        if (allowed) await expect(p).rejects.toThrow("database touched");
        else await expect(p).rejects.toBeInstanceOf(ForbiddenError);
      });
    }
  }
});
