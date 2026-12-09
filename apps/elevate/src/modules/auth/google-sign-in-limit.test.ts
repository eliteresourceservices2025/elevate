import { describe, expect, it, vi } from "vitest";

// "Sign in with Google" must use its own limit, not the password one that everyone on a shared address would use up together.

const allow = vi.hoisted(() => vi.fn(async () => false));
vi.mock("@/lib/rate-limit", () => ({ allowRequest: allow, clientIp: async () => "203.0.113.5" }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));
vi.mock("@/modules/audit/write", () => ({ writeAudit: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

describe("signInWithGoogle", () => {
  it("is limited by its own policy, per address", async () => {
    const { signInWithGoogle } = await import("./actions");
    const result = await signInWithGoogle();
    expect(allow).toHaveBeenCalledWith("loginOauth", "203.0.113.5");
    expect(result.ok).toBe(false);
  });
});
