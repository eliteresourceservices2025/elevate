import { definePermissions } from "@/lib/roles";

// Matrix row: contact support. Everyone may ask for help; HR and Super Admin read and close the requests.
// Source of truth: docs/architecture-plan.md, "Users, roles and permissions".
export const supportPermissions = definePermissions({
  "support.create": { roles: { super_admin: "own", hr_admin: "own", team_lead: "own", recruiter: "own", executive: "own", employee: "own" } },
  "support.manage": { roles: { super_admin: "all", hr_admin: "all" } },
  // Tickets routed to the person's lead (hours and outages). A lead reaches their own time chain only.
  "support.handle": { roles: { super_admin: "all", hr_admin: "all", team_lead: "team" } },
  // Tickets for the desk (device, sign-in, tracker app, other): HR and the people a Super Admin picks. Never a lead by role.
  "support.handle_desk": { roles: { super_admin: "all", hr_admin: "all" }, alsoFlag: { support_agent: "all" } },
  "support.manage_settings": { roles: { super_admin: "all", hr_admin: "all" } },
  "support.designate_agent": { roles: { super_admin: "all" } },
});
