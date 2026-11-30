import { definePermissions } from "@/lib/roles";

// Boards are for internal staff (owner decision 2026-11-27). A role only opens the door: every board and card is also checked against
// membership (or being the card's assignee) in projects/service.ts.
const STAFF = { super_admin: "all", hr_admin: "all", team_lead: "all", recruiter: "all", executive: "all" } as const;

export const projectsPermissions = definePermissions({
  "projects.create_board": { roles: STAFF },
  "projects.use": { roles: STAFF },
  // List every board by name and members, join one (audited, the owners are told), archive it or hand it over. Never card data without joining.
  "projects.manage_all": { roles: { super_admin: "all", hr_admin: "all" } },
  // Save a board as a template, rename and archive templates. Using one needs only create_board.
  "projects.manage_templates": { roles: { super_admin: "all", hr_admin: "all" } },
  // The cards a person is assigned to, which is how a contractor/VA works on a task.
  "projects.my_tasks": { roles: { super_admin: "own", hr_admin: "own", team_lead: "own", recruiter: "own", executive: "own", employee: "own" } },
});
