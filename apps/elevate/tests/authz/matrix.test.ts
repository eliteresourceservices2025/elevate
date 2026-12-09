import { describe, expect, it } from "vitest";
import { ForbiddenError, PERMISSIONS, authorize, can, scopeFor, type ActionName } from "@/lib/authz";
import { ROLE_SLUGS, type RoleSlug, type Scope } from "@/lib/roles";

// Written by hand from docs/architecture-plan.md ("Users, roles and permissions"), NOT derived
// from the registry. If you add or change an action, update this table in the same commit.
// Column order: super_admin, hr_admin, team_lead, recruiter, executive, employee.
// A = all, T = team, O = own, "-" = no access.
// Deferred (grant nothing yet): recruiter "hand-off only" for onboarding.
const EXPECTED: Record<string, string> = {
  "people.view_directory": "A A A A A A",
  // The People list and name search: everyone above the contractor/VA role. A VA keeps their own profile and sees only their own line on the org chart.
  "people.browse_directory": "A A A A A -",
  "org.view_full_chart": "A A A A A -",
  "people.view_profile": "A A T - - O",
  "people.view_sensitive": "A A - - - O",
  "people.edit_profile": "A A - - - -",
  "people.request_contact_change": "- - - - - O",
  "people.create": "A A - - - -",
  "people.archive": "A A - - - -",
  "people.merge": "A A - - - -",
  "people.edit_sensitive": "A A - - - -",
  "people.approve_change": "A A - - - -",
  "people.view_client_assignments": "A A T - - O",
  "people.manage_assignments": "A A - - - -",
  "people.manage_clients": "A A - - - -",
  "people.manage_custom_fields": "A A - - - -",
  "people.view_history": "A A T - - O",
  "org.view_chart": "A A A A A A",
  "org.manage_structure": "A A - - - -",
  "org.manage_reporting": "A A - - - -",
  "documents.view": "A A - - - O",
  "documents.upload": "A A - - - O",
  "documents.verify": "A A - - - -",
  "documents.organize": "A A - - - O",
  "documents.archive": "A A - - - O",
  "documents.manage_types": "A A - - - -",
  "documents.view_overview": "A A - - - -",
  "documents.view_company": "A A A A A A",
  "documents.manage_company": "A A - - - -",
  "documents.rename": "A A - - - -",
  "documents.restore": "A A - - - -",
  "documents.delete": "A A - - - -",
  "documents.bulk": "A A - - - -",
  "announcements.view": "A A A A A A",
  "announcements.manage": "A A - - - -",
  "announcements.acknowledge": "O O O O O O",
  "announcements.view_status": "A A T - - -",
  "announcements.remind": "A A - - - -",
  "announcements.delete": "A A - - - -",
  "announcements.manage_popups": "A A - - - -",
  "announcements.export": "A A - - - -",
  "notifications.read": "O O O O O O",
  "messages.use": "O O O O O O",
  "messages.create_group": "A A - - - -",
  "messages.manage_group": "A A - - - -",
  "messages.invite_guests": "A A - - - -",
  "calls.start": "O O O O O O",
  "calls.join": "O O O O O O",
  "calls.start_townhall": "A A - - A -",
  "calls.record": "- - - - - -", // recorder flag only (a Super Admin picks the people)
  "calls.manage_recorders": "A - - - - -",
  "calls.settings": "A - - - - -",
  "usage.view": "A - - - A -",
  "usage.manage": "A - - - - -",
  "chataccess.request": "A A - - - -", // HR Admin (or a Super Admin) asks for a chat or recording they are not part of
  "chataccess.decide": "A - - - - -", // a DIFFERENT Super Admin decides
  "chataccess.list": "A O - - - -",
  "chataccess.read": "O O - - - -", // only the person who asked reads what was granted
  "privacy.view_my_data": "O O O O O O",
  "privacy.export_my_data": "O O O O O O",
  "privacy.request_data_rights": "O O O O O O",
  "timeoff.approve": "A A T - T -",
  "timeoff.approve_final": "A A - - - -",
  "timeoff.request": "O O O O O O",
  "timeoff.file_for_others": "A A - - - -",
  "timeoff.cancel": "A A - - - O",
  "timeoff.view_requests": "A A T - - O",
  "timeoff.view_calendar": "A A A A A A",
  "timeoff.view_balance": "A A T - - O",
  "timeoff.award": "A A - - - -",
  "timeoff.adjust": "A A - - - -",
  "timeoff.view_overview": "A A T - - -",
  "timeoff.manage_types": "A A - - - -",
  "timeoff.manage_holidays": "A A - - - -",
  "timeoff.view_holidays": "A A A A A A",
  "attendance.view": "A A T - - O",
  "attendance.view_summary": "A A T - A -",
  "tracker.enroll": "O O O O O O",
  "tracker.download": "O O O O O O",
  "tracker.manage_releases": "A A - - - -",
  "tracker.revoke_device": "A A O O O O",
  "activity.view_own": "O O O O O O",
  "activity.view": "A A T - - O",
  "activity.view_summary": "A A T - A -",
  "activity.view_shots": "A A T - - O",
  "activity.manage": "A A - - - -",
  "attendance.clock": "O O O O O O",
  "attendance.request_correction": "O O O O O O",
  "attendance.edit_hours": "A A T - - -",
  "attendance.set_preferences": "O O O O O O",
  "attendance.approve_correction": "A A T - - -",
  "attendance.manage_rules": "A A - - - -",
  "attendance.file_for_others": "A A T - - -",
  "attendance.notes": "O O O O O O",
  "attendance.notes_view": "A A T - - -",
  "jibble.manage": "A A - - - -",
  "health.view": "A A - - - -",
  "health.view_status": "A A - - A -",
  "schedules.view": "A A T - - O",
  "schedules.manage": "A A - - - -",
  "extra_hours.request": "O O O O O O",
  "extra_hours.file_for_others": "A A T - - -",
  "extra_hours.decide": "A A T - - -",
  "makeup.request": "O O O O O O",
  "makeup.decide": "A A T - - -",
  "hours.approve": "A A T - - -",
  "hours.export": "A A - - - -",
  "recruiting.view": "A A T A - -", // a lead's team scope = on that opening's hiring team
  "recruiting.summary": "A A T A A -", // counts only for the executive
  "recruiting.manage_openings": "A A - A - -",
  "recruiting.move": "A A - A - -",
  "recruiting.interview": "A A - A - -",
  "recruiting.tag": "A A - A - -",
  "recruiting.bulk": "A A - A - -",
  "recruiting.pool": "A A - A - -",
  "recruiting.merge": "A A - - - -",
  "recruiting.reports": "A A - A - -",
  "recruiting.manage_email_templates": "A A - - - -",
  "recruiting.scorecard": "O O O O - -", // only your own, only as an interviewer on that interview
  "recruiting.download_resume": "A A T A - -",
  "recruiting.connect_calendar": "O O - O - -", // your own Google Calendar only
  "recruiting.manage_retention": "A A - - - -",
  // Applicant pool: HR, Recruiter and Super Admin keep it; Executives read it. Import and erasing personal data are HR only.
  "pool.view": "A A - A A -",
  "pool.manage": "A A - A - -",
  "pool.interview": "A A - A - -",
  "pool.share": "A A - A - -",
  "pool.import": "A A - - - -",
  "pool.erase": "A A - - - -",
  "recruiting.delete_opening": "A A - - - -",
  "recruiting.delete_application": "A - - - - -", // Super Admin only: erases an application for good
  "people.manage_retention": "A A - - - -",
  "offers.manage_templates": "A A - - - -",
  "offers.make": "A A - A - -",
  "offers.hire": "A A - - - -",
  "offers.view": "A A T A - -", // a lead's team scope = on that job's hiring team
  "signing.manage": "A A - - - -",
  "signing.delete_test": "A - - - - -",
  "signing.view_own": "O O O O O O",
  "signing.sign": "O O O O O O",
  "onboarding.manage": "A A T - - -",
  "onboarding.view": "A A T O O O",
  "onboarding.manage_templates": "A A - - - -",
  "onboarding.start": "A A - - - -",
  "offboarding.view": "A A T O O O",
  "offboarding.manage": "A A - - - -",
  "offboarding.exit_interview": "O O O O O O",
  "certificates.issue": "A A - - - -",
  "onboarding.view_own_tasks": "- - - - - O",
  "reviews.view": "A A T - - O",
  "reviews.summary": "A A - - A -",
  "reviews.waive": "A A T - - -",
  "reviews.manage_templates": "A A - - - -",
  "reviews.manage_cycles": "A A - - - -",
  "reviews.write_self": "O O O O O O",
  "reviews.write_lead": "A A T - - -",
  "reviews.calibrate": "A A - - - -",
  "reviews.share": "A A - - - -",
  "reviews.acknowledge": "O O O O O O",
  "goals.view": "A A T - - O",
  "goals.manage": "A A T - - O",
  "safevoice.handle": "- - - - - -", // handler flag only
  "safevoice.view_counts": "- - - - A -",
  "assets.view": "A A T - - O",
  "assets.manage": "A A - - - -",
  "assets.assign": "A A - - - -",
  "credentials.view": "A A T - - O",
  "credentials.manage": "A A - - - -",
  "analytics.view": "A A T - A -",
  "analytics.view_hiring": "A A - A A -",
  "dashboard.view": "O O O O O O",
  "dashboard.customize": "O O O O O O",
  "search.use": "O O O O O O",
  "tour.complete": "O O O O O O",
  "people.manage_photo": "A A O O O O",
  "people.set_birthday_visibility": "O O O O O O",
  "demographics.view_pronouns": "A A A A A A",
  "demographics.view_shared": "A A A A A A",
  "demographics.view_own": "O O O O O O",
  "demographics.edit_own": "O O O O O O",
  "demographics.view_summary": "A A - - - -",
  "hours.mark_test": "A A T - - -",
  "hours.reopen": "A A T - - -",
  "learn.launch": "O O O O O O",
  "learn.view_status": "A A T - - -",
  "learn.view_compliance": "A A - - A -",
  "learn.view_results": "A A - - - -",
  "learn.assign": "A A - - - -",
  "learn.grant_retry": "A A - - - -",
  "learn.export_evidence": "A A - - - -",
  "learn.manage_content": "A A - - - -", // plus the Privacy Officer flag
  "support.create": "O O O O O O",
  "support.handle": "A A T - - -", // tickets routed to the lead (hours, outages)
  "support.handle_desk": "A A - - - -", // plus the support agent flag
  "support.manage_settings": "A A - - - -",
  "support.designate_agent": "A - - - - -",
  "projects.create_board": "A A A A A -", // internal staff run boards; a contractor/VA never does
  "projects.use": "A A A A A -", // plus board membership, checked in the service
  "projects.manage_all": "A A - - - -",
  "projects.my_tasks": "O O O O O O", // a VA sees the cards they are assigned to
  "projects.manage_templates": "A A - - - -", // save, rename and archive board templates; using one needs only create_board
  "help.view": "A A A A A A",
  "incidents.report": "O O O O O O",
  "incidents.handle": "A A - - - -", // plus the Privacy Officer flag
  "incidents.designate": "A A - - - -",
  "recruiting.manage_careers_page": "A A - A - -",
  "imports.manage": "A A - - - -",
  "scheduleimport.manage": "A A - - - -",
  "analytics.export": "A A - - - -",
  "settings.manage_roles": "A - - - - -",
  "settings.set_safevoice_handler": "A - - - - -",
  "settings.set_payroll_access": "A - - - - -",
  "settings.set_payroll_signatory": "A - - - - -",
  "settings.reset_mfa": "A - - - - -",
  "settings.deactivate_account": "A - - - - -",
  "settings.view_audit": "A - - - - -",
  "settings.manage_policies": "A A - - - -",
  "invitations.create": "A A - - - -",
  // payroll level only: no role grants these (the level is checked in the "payroll access" test below)
  "payroll.view": "- - - - - -",
  "payroll.view_history": "- - - - - -",
  "payroll.prepare": "- - - - - -",
  "payroll.manage_rates": "- - - - - -",
  "payroll.mark_paid": "- - - - - -",
  "payroll.export": "- - - - - -",
  "payroll.approve": "- - - - - -",
  "payroll.manage_test_runs": "- - - - - -",
  "payroll.purge_archived": "- - - - - -",
  "payroll.release_statements": "- - - - - -",
  "payroll.view_own": "O O O O O O",
  // client invoices: roles only (a payroll level adds nothing)
  "invoices.view": "A A - - A -",
  "invoices.create": "A A - - A -",
  "invoices.manage_rates": "A A - - A -",
  "invoices.manage": "A A - - A -",
  "invoices.delete": "A A - - A -",
  // Client pipeline (owner decisions 2026-12-04): prospects and VA deals, Executive, HR Admin and Super Admin only.
  "clientpipeline.view": "A A - - A -",
  "clientpipeline.edit": "A A - - A -",
  "clientpipeline.import": "A A - - A -",
};

const SCOPE_CODE: Record<string, Scope | null> = { A: "all", T: "team", O: "own", "-": null };
const actions = Object.keys(PERMISSIONS) as ActionName[];
const userWith = (...roles: RoleSlug[]) => ({ id: "actor", roles });

// Super Admin can do everything HR Admin, Team Lead and Recruiter can do, at the widest scope any of them has. Safe Voice cases are
// the one deliberate exception (a person flag, never a role).
describe("Super Admin is never behind HR Admin, Team Lead or Recruiter", () => {
  const rank = { own: 1, team: 2, all: 3 } as const;
  for (const [action, rule] of Object.entries(PERMISSIONS)) {
    if ((rule as { requiresFlag?: string }).requiresFlag) continue;
    const roles = rule.roles as Partial<Record<RoleSlug, Scope>>;
    const best = (["hr_admin", "team_lead", "recruiter"] as const).map((r) => roles[r]).filter((s): s is Scope => Boolean(s)).sort((a, b) => rank[b] - rank[a])[0];
    if (!best) continue;
    it(`${action}`, () => {
      const own = roles.super_admin;
      expect(own, `Super Admin has no access to ${action}`).toBeDefined();
      expect(rank[own as Scope]).toBeGreaterThanOrEqual(rank[best]);
    });
  }
});

describe("permission matrix", () => {
  it("has an expected row for every action, and no extra rows", () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...actions].sort());
  });

  for (const action of actions) {
    describe(action, () => {
      // eslint-disable-next-line security/detect-object-injection -- action comes from PERMISSIONS keys
      const codes = EXPECTED[action].split(" ");

      ROLE_SLUGS.forEach((role, i) => {
        // eslint-disable-next-line security/detect-object-injection -- index of a fixed tuple
        const expected = SCOPE_CODE[codes[i]];
        it(`${role} -> ${expected ?? "no access"}`, () => {
          expect(scopeFor(userWith(role), action)).toBe(expected);
        });
      });
    });
  }
});

describe("can() and resources", () => {
  it("'all' needs no resource", () => {
    expect(can(userWith("hr_admin"), "people.view_profile")).toBe(true);
  });

  it("'own' allows only the owner and fails closed without a resource", () => {
    const me = userWith("employee");
    expect(can(me, "people.view_profile", { ownerUserId: "actor" })).toBe(true);
    expect(can(me, "people.view_profile", { ownerUserId: "someone-else" })).toBe(false);
    expect(can(me, "people.view_profile")).toBe(false);
  });

  it("'team' needs the actor in the target's manager chain and fails closed without it", () => {
    const lead = userWith("team_lead");
    expect(can(lead, "timeoff.approve", { ownerUserId: "x", managerChainUserIds: ["actor", "boss"] })).toBe(true);
    expect(can(lead, "timeoff.approve", { ownerUserId: "x", managerChainUserIds: ["boss"] })).toBe(false);
    expect(can(lead, "timeoff.approve", { ownerUserId: "x" })).toBe(false);
  });

  it("combines roles: a team lead is also an employee and the widest matching scope wins", () => {
    const both = userWith("team_lead", "employee");
    expect(scopeFor(both, "people.view_profile")).toBe("team");
    expect(can(both, "people.view_profile", { ownerUserId: "actor" })).toBe(true); // own, via employee
    expect(can(both, "people.view_profile", { ownerUserId: "x", managerChainUserIds: ["actor"] })).toBe(true);
    expect(can(both, "people.view_profile", { ownerUserId: "x", managerChainUserIds: [] })).toBe(false);
  });

  it("a user with no roles gets nothing", () => {
    for (const action of actions) expect(can({ id: "actor", roles: [] }, action, { ownerUserId: "actor" })).toBe(false);
  });
});

describe("Safe Voice handlers", () => {
  it("no role opens case access, including Super Admin and HR Admin", () => {
    for (const role of ROLE_SLUGS) expect(can(userWith(role), "safevoice.handle")).toBe(false);
  });

  it("only a named handler can", () => {
    expect(can({ id: "h", roles: ["employee"], isSafevoiceHandler: true }, "safevoice.handle")).toBe(true);
    expect(can({ id: "h", roles: ["employee"], isSafevoiceHandler: false }, "safevoice.handle")).toBe(false);
  });

  it("the handler flag does not widen any other action", () => {
    const handler = { id: "h", roles: ["employee"] as RoleSlug[], isSafevoiceHandler: true };
    expect(can(handler, "settings.manage_roles")).toBe(false);
    expect(can(handler, "people.view_profile", { ownerUserId: "x" })).toBe(false);
  });
});

describe("Privacy Officer flag", () => {
  it("adds incident handling to any role and widens nothing else", () => {
    const officer = { id: "p", roles: ["employee"] as RoleSlug[], isPrivacyOfficer: true };
    expect(can(officer, "incidents.handle")).toBe(true);
    expect(can({ id: "p", roles: ["employee"] as RoleSlug[], isPrivacyOfficer: false }, "incidents.handle")).toBe(false);
    expect(can(officer, "incidents.designate")).toBe(false);
    expect(can(officer, "settings.manage_roles")).toBe(false);
    expect(can(officer, "people.view_profile", { ownerUserId: "x" })).toBe(false);
    expect(can(officer, "safevoice.handle")).toBe(false);
  });

  it("a Safe Voice handler flag does not open incidents", () => {
    expect(can({ id: "h", roles: ["employee"], isSafevoiceHandler: true }, "incidents.handle")).toBe(false);
  });
});

const level = (payrollAccess: "preparer" | "approver" | "viewer" | null) => ({ id: "p", roles: ["super_admin"] as RoleSlug[], payrollAccess });
describe("payroll access", () => {
  it("comes only from the level", () => {
    expect(can(level(null), "payroll.view")).toBe(false);
    expect(can(level("viewer"), "payroll.view")).toBe(true);
    expect(can(level("viewer"), "payroll.view_history")).toBe(true);
    expect(can(level("viewer"), "payroll.prepare")).toBe(false);
    expect(can(level("preparer"), "payroll.prepare")).toBe(true);
    expect(can(level("preparer"), "payroll.approve")).toBe(false);
    expect(can(level("approver"), "payroll.approve")).toBe(true);
    // Releasing statements to the contractors: a Preparer or an Approver, never a viewer or a person with no level.
    expect(can(level("approver"), "payroll.release_statements")).toBe(true);
    expect(can(level("preparer"), "payroll.release_statements")).toBe(true);
    expect(can(level("viewer"), "payroll.release_statements")).toBe(false);
    expect(can(level(null), "payroll.release_statements")).toBe(false);
    // Paying: both working levels (owner decision 2026-11-12), never a viewer or a person with no level.
    expect(can(level("approver"), "payroll.export")).toBe(true);
    expect(can(level("approver"), "payroll.mark_paid")).toBe(true);
    expect(can(level("preparer"), "payroll.export")).toBe(true);
    expect(can(level("viewer"), "payroll.export")).toBe(false);
    expect(can(level("viewer"), "payroll.mark_paid")).toBe(false);
    expect(can(level(null), "payroll.export")).toBe(false);
    // Test runs (mark, archive, restore): both working levels, never a viewer or a person with no level.
    expect(can(level(null), "payroll.manage_test_runs")).toBe(false);
    expect(can(level("viewer"), "payroll.manage_test_runs")).toBe(false);
    expect(can(level("preparer"), "payroll.manage_test_runs")).toBe(true);
    expect(can(level("approver"), "payroll.manage_test_runs")).toBe(true);
    // Deleting archived test runs for good: the same two working levels.
    expect(can(level(null), "payroll.purge_archived")).toBe(false);
    expect(can(level("viewer"), "payroll.purge_archived")).toBe(false);
    expect(can(level("preparer"), "payroll.purge_archived")).toBe(true);
    expect(can(level("approver"), "payroll.purge_archived")).toBe(true);
  });

  it("no role, not even Super Admin, opens a payroll action without a level", () => {
    for (const role of ROLE_SLUGS)
      for (const action of ["payroll.view", "payroll.prepare", "payroll.approve", "payroll.mark_paid"] as const)
        expect(can({ id: "p", roles: [role], payrollAccess: null }, action)).toBe(false);
  });

  it("the level does not widen anything outside payroll", () => {
    expect(can({ id: "p", roles: ["employee"], payrollAccess: "preparer" }, "settings.set_payroll_access")).toBe(false);
    expect(can({ id: "p", roles: ["employee"], payrollAccess: "preparer" }, "settings.set_payroll_signatory")).toBe(false);
    expect(can({ id: "p", roles: ["super_admin"], payrollAccess: null }, "settings.set_payroll_signatory")).toBe(true);
    expect(can({ id: "p", roles: ["employee"], payrollAccess: "preparer" }, "people.view_sensitive", { ownerUserId: "x" })).toBe(false);
  });
});

describe("authorize()", () => {
  it("resolves when allowed and throws ForbiddenError when not", async () => {
    await expect(authorize(userWith("super_admin"), "settings.manage_roles")).resolves.toBeUndefined();
    await expect(authorize(userWith("hr_admin"), "settings.manage_roles")).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("support agents", () => {
  it("gives the flag the desk queue only, never the lead-routed tickets or the settings", () => {
    const agent = { id: "a", roles: ["employee"] as RoleSlug[], isSupportAgent: true };
    expect(can(agent, "support.handle_desk")).toBe(true);
    expect(can(agent, "support.handle", { managerChainUserIds: ["a"] })).toBe(false);
    expect(can(agent, "support.manage_settings")).toBe(false);
    expect(can({ id: "a", roles: ["employee"] as RoleSlug[] }, "support.handle_desk")).toBe(false);
  });
});
