import { describe, expect, it } from "vitest";
import { can } from "@/lib/authz";
import { ROLE_SLUGS, type RoleSlug } from "@/lib/roles";

// Service usage: Super Admin and Executive read it (the case for an upgrade); only a Super Admin changes limits or types figures in.

const user = (role: RoleSlug) => ({ id: "11111111-1111-4111-8111-111111111111", roles: [role] });

describe("service usage", () => {
  it("only Super Admin and Executive may read it", () => {
    expect([...ROLE_SLUGS.filter((r) => can(user(r), "usage.view"))].sort()).toEqual(["executive", "super_admin"]);
  });
  it("only a Super Admin may change anything", () => {
    expect(ROLE_SLUGS.filter((r) => can(user(r), "usage.manage"))).toEqual(["super_admin"]);
  });
  it("a client guest has no access", () => {
    const guest = { id: "g", roles: [], isGuest: true };
    expect(can(guest, "usage.view")).toBe(false);
    expect(can(guest, "usage.manage")).toBe(false);
  });
});
