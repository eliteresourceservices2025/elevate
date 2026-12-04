import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROLE_SLUGS, type RoleSlug } from "@/lib/roles";

// Applicant pool actions run as each of the six roles with the database mocked to throw: a role without access is refused before
// anything touches data. What the actions do after that is covered by tests/integration/talent-pool.test.ts.

const currentUser = vi.hoisted(() => ({ value: null as unknown }));

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => currentUser.value) }));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get: () => { throw new Error("database touched"); } }) }));
vi.mock("@/modules/audit/write", () => ({ writeAudit: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const actions = await import("@/modules/talent-pool/actions");
const fileActions = await import("@/modules/talent-pool/file-actions");
const interviewActions = await import("@/modules/talent-pool/interview-actions");
const shareActions = await import("@/modules/talent-pool/share-actions");

const ID = "11111111-1111-4111-8111-111111111111";
const NO_ACCESS = "You do not have access to do that.";
const MANAGERS: RoleSlug[] = ["super_admin", "hr_admin", "recruiter"];
const HR: RoleSlug[] = ["super_admin", "hr_admin"];

const as = (role: RoleSlug) => {
  currentUser.value = { id: "33333333-3333-4333-8333-333333333333", email: "actor@example.com", roles: [role] };
};

const cases: { name: string; allowed: RoleSlug[]; call: () => Promise<{ ok: boolean; error?: string }> }[] = [
  { name: "saveApplicant", allowed: MANAGERS, call: () => actions.saveApplicant({ fullName: "Ana Cruz" }) },
  { name: "setApplicantStatus", allowed: MANAGERS, call: () => actions.setApplicantStatus({ applicantId: ID, status: "active_pool" }) },
  { name: "bulkSetStatus", allowed: MANAGERS, call: () => actions.bulkSetStatus({ applicantIds: [ID], status: "active_pool" }) },
  { name: "recordConsent", allowed: MANAGERS, call: () => actions.recordConsent({ applicantId: ID, method: "phone", at: "2026-12-01" }) },
  { name: "withdrawConsent", allowed: MANAGERS, call: () => actions.withdrawConsent({ applicantId: ID }) },
  { name: "archiveApplicant", allowed: MANAGERS, call: () => actions.archiveApplicant({ applicantId: ID }) },
  { name: "restoreApplicant", allowed: MANAGERS, call: () => actions.restoreApplicant({ applicantId: ID }) },
  { name: "saveFolder", allowed: MANAGERS, call: () => actions.saveFolder({ name: "Medical VA" }) },
  { name: "archiveFolder", allowed: MANAGERS, call: () => actions.archiveFolder({ id: ID }) },
  { name: "setFolderMembers", allowed: MANAGERS, call: () => actions.setFolderMembers({ folderId: ID, add: [ID], remove: [] }) },
  { name: "addFromApplication", allowed: MANAGERS, call: () => actions.addFromApplication({ applicationId: ID }) },
  { name: "requestPoolFileUpload", allowed: MANAGERS, call: () => fileActions.requestPoolFileUpload({ applicantId: ID, kind: "resume", fileName: "cv.pdf", mimeType: "application/pdf", sizeBytes: 1000 }) },
  { name: "finalizePoolFileUpload", allowed: MANAGERS, call: () => fileActions.finalizePoolFileUpload({ id: ID }) },
  { name: "cancelPoolFileUpload", allowed: MANAGERS, call: () => fileActions.cancelPoolFileUpload({ id: ID }) },
  { name: "archivePoolFile", allowed: MANAGERS, call: () => fileActions.archivePoolFile({ id: ID }) },
  { name: "scheduleEvent", allowed: MANAGERS, call: () => interviewActions.scheduleEvent({ applicantId: ID, kind: "initial_interview", startsAt: "2026-12-05T09:30", minutes: 30 }) },
  { name: "updateEvent", allowed: MANAGERS, call: () => interviewActions.updateEvent({ id: ID, applicantId: ID, kind: "system_check", startsAt: "2026-12-05T09:30", minutes: 30 }) },
  { name: "setEventOutcome", allowed: MANAGERS, call: () => interviewActions.setEventOutcome({ eventId: ID, outcome: "confirmed" }) },
  { name: "logFollowUp", allowed: MANAGERS, call: () => interviewActions.logFollowUp({ applicantId: ID, about: "vr", channel: "call" }) },
  { name: "createShare", allowed: MANAGERS, call: () => shareActions.createShare({ title: "Acme", showContact: true, days: 14, applicantIds: [ID] }) },
  { name: "updateShare", allowed: MANAGERS, call: () => shareActions.updateShare({ id: ID, title: "Acme", showContact: true }) },
  { name: "extendShare", allowed: MANAGERS, call: () => shareActions.extendShare({ id: ID, days: 14 }) },
  { name: "revokeShare", allowed: MANAGERS, call: () => shareActions.revokeShare({ id: ID }) },
  { name: "rotateShareLink", allowed: MANAGERS, call: () => shareActions.rotateShareLink({ id: ID }) },
  { name: "addShareItems", allowed: MANAGERS, call: () => shareActions.addShareItems({ shareId: ID, applicantIds: [ID] }) },
  { name: "removeShareItem", allowed: MANAGERS, call: () => shareActions.removeShareItem({ shareId: ID, applicantId: ID }) },
  { name: "eraseApplicant", allowed: HR, call: () => actions.eraseApplicant({ applicantId: ID, confirm: "ERASE" }) },
];

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

describe("Opening an applicant pool file, every role", () => {
  // Anyone who may see the pool may open its files (the Executive included, read-only); everyone else is refused before the database.
  const VIEWERS: RoleSlug[] = ["super_admin", "hr_admin", "recruiter", "executive"];
  for (const role of ROLE_SLUGS) {
    const allowed = VIEWERS.includes(role);
    it(`${role}: ${allowed ? "passes authorize()" : "is refused"}`, async () => {
      const { openPoolFile } = await import("@/modules/talent-pool/files");
      const { ForbiddenError } = await import("@/lib/authz");
      as(role);
      const error = await openPoolFile(currentUser.value as never, ID, "download").then(
        () => null,
        (e: unknown) => e,
      );
      if (allowed) expect(error).not.toBeInstanceOf(ForbiddenError);
      else expect(error).toBeInstanceOf(ForbiddenError);
    });
  }
});

describe("Applicant pool actions, every role", () => {
  for (const c of cases) {
    describe(c.name, () => {
      for (const role of ROLE_SLUGS) {
        const allowed = c.allowed.includes(role);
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
