import { beforeEach, describe, expect, it, vi } from "vitest";

// Reloading the setup page must show the same unfinished authenticator, not make a new one:
// a new one kills the QR code already scanned and makes Supabase email "a verification method was removed".

type Factor = { id: string; factor_type: "totp"; status: "verified" | "unverified" };

const state = vi.hoisted(() => ({
  userId: "11111111-1111-4111-8111-111111111111",
  factors: [] as unknown[],
  jar: new Map<string, { value: string; options: Record<string, unknown> }>(),
  made: 0,
}));

const unenroll = vi.hoisted(() => vi.fn());
const enroll = vi.hoisted(() => vi.fn());
const listError = vi.hoisted(() => ({ value: null as { message: string } | null }));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => {
      const found = state.jar.get(name);
      return found ? { name, value: found.value } : undefined;
    },
    set: (name: string, value: string, options: Record<string, unknown> = {}) => {
      if (options.maxAge === 0) state.jar.delete(name);
      else state.jar.set(name, { value, options });
    },
  }),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ allowRequest: async () => true, clientIp: async () => "203.0.113.1" }));
vi.mock("@/modules/audit/write", () => ({ writeAudit: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: state.userId, email: "va@example.com", app_metadata: {} } } }),
      mfa: {
        listFactors: async () =>
          listError.value ? { data: null, error: listError.value } : { data: { all: [...state.factors] }, error: null },
        unenroll,
        enroll,
        challengeAndVerify: async () => ({ error: null }),
      },
    },
  }),
}));

process.env.FIELD_ENCRYPTION_KEYS = `v1:${Buffer.alloc(32, 7).toString("base64")}`;

const { startTotpEnrollment, verifyTotp } = await import("./actions");

const factors = () => state.factors as Factor[];
const COOKIE = "elevate_mfa_setup";

async function start() {
  const result = await startTotpEnrollment();
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

beforeEach(() => {
  vi.useRealTimers();
  state.userId = "11111111-1111-4111-8111-111111111111";
  state.factors = [];
  state.jar.clear();
  listError.value = null;
  state.made = 0;
  unenroll.mockReset().mockImplementation(async ({ factorId }: { factorId: string }) => {
    state.factors = factors().filter((f) => f.id !== factorId);
    return { error: null };
  });
  enroll.mockReset().mockImplementation(async () => {
    const n = ++state.made;
    const id = `factor-${n}`;
    state.factors.push({ id, factor_type: "totp", status: "unverified" });
    return { data: { id, totp: { secret: `SECRET${n}`, uri: `otpauth://totp/ELEVATE?secret=SECRET${n}` } }, error: null };
  });
});

describe("authenticator setup", () => {
  it("shows the same setup again on reload, without removing anything", async () => {
    const first = await start();
    const second = await start();

    expect(second).toEqual(first);
    expect(enroll).toHaveBeenCalledTimes(1);
    expect(unenroll).not.toHaveBeenCalled();
  });

  it("keeps the key unreadable and away from page scripts", async () => {
    await start();
    const cookie = state.jar.get(COOKIE);

    expect(cookie?.value).not.toContain("SECRET1");
    expect(cookie?.options).toMatchObject({ httpOnly: true, sameSite: "strict", path: "/mfa" });
  });

  it("makes a new setup once the kept one is too old", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-09T00:00:00Z") });
    await start();
    vi.setSystemTime(new Date("2026-12-09T00:16:00Z"));

    expect((await start()).factorId).toBe("factor-2");
    expect(unenroll).toHaveBeenCalledWith({ factorId: "factor-1" });
  });

  it("makes a new setup when the kept one no longer exists (reset by an admin)", async () => {
    await start();
    state.factors = [];

    expect((await start()).factorId).toBe("factor-2");
  });

  it("never gives one person's setup to another on a shared computer", async () => {
    await start();
    state.userId = "22222222-2222-4222-8222-222222222222";

    expect((await start()).secret).toBe("SECRET2");
  });

  it("makes a new setup when the cookie was tampered with", async () => {
    await start();
    state.jar.set(COOKIE, { value: "v1:not-real", options: {} });

    expect((await start()).factorId).toBe("factor-2");
  });

  it("still shows the code when it cannot be kept", async () => {
    const keys = process.env.FIELD_ENCRYPTION_KEYS;
    vi.resetModules();
    process.env.FIELD_ENCRYPTION_KEYS = "not-a-key";
    const fresh = await import("./actions");

    const result = await fresh.startTotpEnrollment();
    process.env.FIELD_ENCRYPTION_KEYS = keys;

    expect(result).toMatchObject({ ok: true, data: { secret: "SECRET1" } });
  });

  it("changes nothing when the factor list cannot be read", async () => {
    await start();
    const kept = state.jar.get(COOKIE)?.value;
    listError.value = { message: "unavailable" };

    expect((await startTotpEnrollment()).ok).toBe(false);
    expect(state.jar.get(COOKIE)?.value).toBe(kept);
    expect(enroll).toHaveBeenCalledTimes(1);
  });

  it("forgets the setup once the code is accepted", async () => {
    const { factorId } = await start();

    await verifyTotp(factorId, { code: "123456" });

    expect(state.jar.has(COOKIE)).toBe(false);
  });
});
