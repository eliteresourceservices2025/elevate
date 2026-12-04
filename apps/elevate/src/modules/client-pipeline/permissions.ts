import { definePermissions } from "@/lib/roles";

// Matrix rows: the client pipeline (owner decisions 2026-12-04). Executive, HR Admin and Super Admin only, all scope.
// Creating a real client at Placed and a draft recruiting opening from a deal ride on `clientpipeline.edit`: they go through the
// people and recruiting service functions, so `people.manage_clients` and `recruiting.manage_openings` stay as they are elsewhere.
export const clientPipelinePermissions = definePermissions({
  "clientpipeline.view": { roles: { super_admin: "all", hr_admin: "all", executive: "all" } },
  "clientpipeline.edit": { roles: { super_admin: "all", hr_admin: "all", executive: "all" } },
  "clientpipeline.import": { roles: { super_admin: "all", hr_admin: "all", executive: "all" } },
});
