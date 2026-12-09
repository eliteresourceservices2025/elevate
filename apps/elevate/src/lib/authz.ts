import { announcementsPermissions } from "@/modules/announcements/permissions";
import { analyticsPermissions } from "@/modules/analytics/permissions";
import { assetsPermissions } from "@/modules/assets/permissions";
import { credentialsPermissions } from "@/modules/credentials/permissions";
import { activityPermissions } from "@/modules/activity/permissions";
import { attendancePermissions } from "@/modules/attendance/permissions";
import { dashboardPermissions } from "@/modules/dashboard/permissions";
import { documentsPermissions } from "@/modules/documents/permissions";
import { helpPermissions } from "@/modules/help/permissions";
import { importsPermissions } from "@/modules/imports/permissions";
import { scheduleImportPermissions } from "@/modules/schedule-import/permissions";
import { incidentsPermissions } from "@/modules/incidents/permissions";
import { healthPermissions } from "@/modules/health/permissions";
import { jibblePermissions } from "@/modules/jibble/permissions";
import { messagesPermissions } from "@/modules/messages/permissions";
import { callsPermissions } from "@/modules/calls/permissions";
import { serviceUsagePermissions } from "@/modules/service-usage/permissions";
import { chatAccessPermissions } from "@/modules/chat-access/permissions";
import { notificationsPermissions } from "@/modules/notifications/permissions";
import { offersPermissions } from "@/modules/offers/permissions";
import { onboardingPermissions } from "@/modules/onboarding/permissions";
import { orgPermissions } from "@/modules/org/permissions";
import { privacyPermissions } from "@/modules/privacy/permissions";
import { projectsPermissions } from "@/modules/projects/permissions";
import { demographicsPermissions } from "@/modules/demographics/permissions";
import { peoplePermissions } from "@/modules/people/permissions";
import { recruitingPermissions } from "@/modules/recruiting/permissions";
import { talentPoolPermissions } from "@/modules/talent-pool/permissions";
import { reviewsPermissions } from "@/modules/reviews/permissions";
import { learnPermissions } from "@/modules/learn/permissions";
import { safevoicePermissions } from "@/modules/safevoice/permissions";
import { invoicesPermissions } from "@/modules/invoices/permissions";
import { clientPipelinePermissions } from "@/modules/client-pipeline/permissions";
import { payrollPermissions } from "@/modules/payroll/permissions";
import { signingPermissions } from "@/modules/signing/permissions";
import { settingsPermissions } from "@/modules/settings/permissions";
import { supportPermissions } from "@/modules/support/permissions";
import { timeoffPermissions } from "@/modules/timeoff/permissions";
import type { PayrollLevel, PermissionRule, RoleSlug, Scope } from "./roles";

// Pure module: no server-only imports, so the authz tests can run it directly.

export const PERMISSIONS = {
  ...peoplePermissions,
  ...demographicsPermissions,
  ...orgPermissions,
  ...documentsPermissions,
  ...announcementsPermissions,
  ...notificationsPermissions,
  ...messagesPermissions,
  ...callsPermissions,
  ...serviceUsagePermissions,
  ...chatAccessPermissions,
  ...privacyPermissions,
  ...timeoffPermissions,
  ...attendancePermissions,
  ...activityPermissions,
  ...jibblePermissions,
  ...healthPermissions,
  ...importsPermissions,
  ...scheduleImportPermissions,
  ...recruitingPermissions,
  ...talentPoolPermissions,
  ...offersPermissions,
  ...signingPermissions,
  ...onboardingPermissions,
  ...reviewsPermissions,
  ...learnPermissions,
  ...safevoicePermissions,
  ...payrollPermissions,
  ...invoicesPermissions,
  ...clientPipelinePermissions,
  ...assetsPermissions,
  ...credentialsPermissions,
  ...supportPermissions,
  ...projectsPermissions,
  ...helpPermissions,
  ...incidentsPermissions,
  ...analyticsPermissions,
  ...dashboardPermissions,
  ...settingsPermissions,
} as const;

export type ActionName = keyof typeof PERMISSIONS;

export type AuthzUser = {
  id: string;
  roles: readonly RoleSlug[];
  isSafevoiceHandler?: boolean;
  /** Payroll level, read fresh on every request; no role grants payroll. */
  payrollAccess?: PayrollLevel | null;
  /** Named individually (privacy incident inbox); a role never grants it. */
  isPrivacyOfficer?: boolean;
  /** Picked by a Super Admin to work the Support desk's own queue; a role never grants it. */
  isSupportAgent?: boolean;
  /** Picked by a Super Admin to record calls (never a guest); a role never grants it. */
  canRecordCalls?: boolean;
  /** A client guest: no roles, Messages only (see requireUser). */
  isGuest?: boolean;
};

/**
 * The record being acted on. `team` scope needs `managerChainUserIds` (the target's
 * reporting chain, resolved by the owning module once the org chart exists in Phase 1.2);
 * without it, team access is denied.
 */
export type Resource = {
  ownerUserId?: string;
  managerChainUserIds?: readonly string[];
};

export class ForbiddenError extends Error {
  constructor(public readonly action: string) {
    super("Forbidden");
    this.name = "ForbiddenError";
  }
}

const rank = (scope: Scope) => (scope === "all" ? 3 : scope === "team" ? 2 : 1);

// Keys are typed action names from PERMISSIONS, so the lookup below cannot be attacker-controlled.
function ruleFor(action: ActionName): PermissionRule {
  // eslint-disable-next-line security/detect-object-injection
  return PERMISSIONS[action] as PermissionRule;
}

/** Every scope the user holds for this action, widest first. Empty means no access. */
function grantedScopes(user: AuthzUser, rule: PermissionRule): Scope[] {
  const scopes: Scope[] = [];

  if (rule.payrollLevels) return user.payrollAccess && rule.payrollLevels.includes(user.payrollAccess) ? ["all"] : [];

  if (rule.requiresFlag === "safevoice_handler") {
    if (user.isSafevoiceHandler && rule.flagScope) scopes.push(rule.flagScope);
    return scopes;
  }

  if (rule.requiresFlag === "call_recorder") {
    if (user.canRecordCalls && rule.flagScope) scopes.push(rule.flagScope);
    return scopes;
  }

  for (const role of user.roles) {
    // eslint-disable-next-line security/detect-object-injection -- `role` is a RoleSlug
    const scope = rule.roles[role];
    if (scope) scopes.push(scope);
  }
  if (user.isPrivacyOfficer && rule.alsoFlag?.privacy_officer) scopes.push(rule.alsoFlag.privacy_officer);
  if (user.isSupportAgent && rule.alsoFlag?.support_agent) scopes.push(rule.alsoFlag.support_agent);
  if (user.isGuest && rule.alsoFlag?.guest) scopes.push(rule.alsoFlag.guest);
  return scopes.sort((a, b) => rank(b) - rank(a));
}

/** The widest scope the user holds for an action, or null. Use it to filter list queries. */
export function scopeFor(user: AuthzUser, action: ActionName): Scope | null {
  return grantedScopes(user, ruleFor(action))[0] ?? null;
}

/** True if the user may perform the action on this resource. Fails closed. */
export function can(user: AuthzUser, action: ActionName, resource?: Resource): boolean {
  const scopes = grantedScopes(user, ruleFor(action));

  return scopes.some((scope) => {
    if (scope === "all") return true;
    if (!resource) return false;
    if (scope === "own") return resource.ownerUserId !== undefined && resource.ownerUserId === user.id;
    return Boolean(resource.managerChainUserIds?.includes(user.id));
  });
}

/** Throws ForbiddenError unless the user may perform the action. Call in every action and query. */
export async function authorize(user: AuthzUser, action: ActionName, resource?: Resource): Promise<void> {
  if (!can(user, action, resource)) throw new ForbiddenError(action);
}
