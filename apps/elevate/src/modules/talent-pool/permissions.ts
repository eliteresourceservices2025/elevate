import { definePermissions } from "@/lib/roles";

// Matrix row: the applicant pool (docs/modules/talent-pool.md). HR, Recruiters and Super Admins keep it and share it with clients;
// Executives read it. Importing a sheet and erasing someone's personal data are for HR and Super Admin only.
export const talentPoolPermissions = definePermissions({
  "pool.view": { roles: { super_admin: "all", hr_admin: "all", recruiter: "all", executive: "all" } },
  "pool.manage": { roles: { super_admin: "all", hr_admin: "all", recruiter: "all" } },
  "pool.interview": { roles: { super_admin: "all", hr_admin: "all", recruiter: "all" } },
  "pool.share": { roles: { super_admin: "all", hr_admin: "all", recruiter: "all" } },
  "pool.import": { roles: { super_admin: "all", hr_admin: "all" } },
  "pool.erase": { roles: { super_admin: "all", hr_admin: "all" } },
});
