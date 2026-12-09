import { definePermissions } from "@/lib/roles";

// Service usage (Settings > Service usage): how much of each outside service's free plan we use. The executives may read it (it is the case for an
// upgrade); only a Super Admin changes limits or types in a figure from a vendor's dashboard.
export const serviceUsagePermissions = definePermissions({
  "usage.view": { roles: { super_admin: "all", executive: "all" } },
  "usage.manage": { roles: { super_admin: "all" } },
});
