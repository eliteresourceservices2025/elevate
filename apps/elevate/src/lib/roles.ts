// Keep in sync with the seed rows in drizzle/0003_roles_seed_and_audit_guard.sql.
export const ROLE_SLUGS = [
  "super_admin",
  "hr_admin",
  "team_lead",
  "recruiter",
  "executive",
  "employee",
] as const;

export type RoleSlug = (typeof ROLE_SLUGS)[number];

export const ROLE_LABELS: Record<RoleSlug, string> = {
  super_admin: "Super Admin",
  hr_admin: "HR Admin",
  team_lead: "Team Lead",
  recruiter: "Recruiter",
  executive: "Executive",
  employee: "Contractor / VA",
};

/** Everyone who signs in holds this role; it cannot be removed. */
export const BASE_ROLE: RoleSlug = "employee";

/** Roles a Super Admin can give with an invitation. Employee is left out: everyone gets it. */
export const GRANTABLE_ROLES = ROLE_SLUGS.filter((r) => r !== BASE_ROLE);

export function isRoleSlug(value: string): value is RoleSlug {
  return (ROLE_SLUGS as readonly string[]).includes(value);
}

/** own < team < all. The widest scope a role holds for an action decides. */
export type Scope = "own" | "team" | "all";

/** Chosen individually by a Super Admin; no role grants payroll. */
export type PayrollLevel = "preparer" | "approver" | "viewer";

export type PermissionRule = {
  /** Scope each role gets. A missing role gets nothing. */
  roles: Partial<Record<RoleSlug, Scope>>;
  /** Extra per-person flag required on top of (or instead of) roles. */
  requiresFlag?: "safevoice_handler" | "call_recorder";
  /** Payroll: only people holding one of these levels (core.users.payroll_access) get the action; roles are ignored. */
  payrollLevels?: readonly PayrollLevel[];
  /** Flag holders get this scope; roles are ignored when set. */
  flagScope?: Scope;
  /** Per-person flags that grant a scope IN ADDITION to the roles (the Privacy Officer: HR and Super Admin keep their role access). */
  /** `guest`: a client guest (no roles at all) gets this scope. Only Messages lists it; every other action stays closed to guests. */
  alsoFlag?: { privacy_officer?: Scope; guest?: Scope; support_agent?: Scope };
};

export function definePermissions<T extends Record<string, PermissionRule>>(rules: T): T {
  return rules;
}

// Typed RoleSlug keys only, so the lookup cannot be attacker-controlled.
export function roleLabel(role: RoleSlug): string {
  // eslint-disable-next-line security/detect-object-injection
  return ROLE_LABELS[role];
}
