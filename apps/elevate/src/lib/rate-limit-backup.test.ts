import { beforeEach, describe, expect, it, vi } from "vitest";

// The backup Redis step of allowRequest, with a fake Redis client (no network, no database).

const calls = vi.hoisted(() => ({ incr: [] as string[], store: new Map<string, number>(), pg: 0 }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("./rate-limit-postgres", () => ({ postgresAllow: vi.fn(async () => { calls.pg++; return true; }) }));
vi.mock("@upstash/redis", () => ({
  Redis: class {
    pipeline() {
      let key = "";
      const p = {
        incr: (k: string) => { key = k; calls.incr.push(k); calls.store.set(k, (calls.store.get(k) ?? 0) + 1); return p; },
        expire: () => p,
        exec: async () => [calls.store.get(key), 1],
      };
      return p;
    }
  },
}));

beforeEach(() => {
  vi.resetModules();
  calls.incr.length = 0;
  calls.store.clear();
  calls.pg = 0;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  process.env.FALLBACK_REDIS_REST_URL = "https://backup.example.test";
  process.env.FALLBACK_REDIS_REST_TOKEN = "t";
});

describe("backup Redis tier", () => {
  it("allows up to the policy limit, then refuses, without touching Postgres", async () => {
    const { allowRequest, POLICIES } = await import("./rate-limit");
    const results: boolean[] = [];
    for (let i = 0; i < POLICIES.login.requests + 2; i++) results.push(await allowRequest("login", "203.0.113.5:a@example.com"));
    expect(results.filter(Boolean)).toHaveLength(POLICIES.login.requests);
    expect(results.at(-1)).toBe(false);
    expect(calls.pg).toBe(0);
  });

  it("never puts the address or email in the Redis key", async () => {
    const { allowRequest } = await import("./rate-limit");
    await allowRequest("login", "203.0.113.5:a@example.com");
    expect(calls.incr[0]).toMatch(/^elevate:login:[0-9a-f]{64}:\d+$/);
  });

  it("counts people separately", async () => {
    const { allowRequest } = await import("./rate-limit");
    for (let i = 0; i < 8; i++) await allowRequest("login", "a");
    expect(await allowRequest("login", "a")).toBe(false);
    expect(await allowRequest("login", "b")).toBe(true);
  });
});

describe("Google sign-in limit", () => {
  it("is much higher than the password limit, because many people share one address", async () => {
    const { POLICIES } = await import("./rate-limit");
    expect(POLICIES.loginOauth.requests).toBeGreaterThanOrEqual(100);
    expect(POLICIES.login.requests).toBeLessThan(POLICIES.loginOauth.requests);
  });
});
