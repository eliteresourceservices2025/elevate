import { beforeEach, describe, expect, it, vi } from "vitest";

// The backup Redis step, with a fake Redis client (no network).

const store = vi.hoisted(() => new Map<string, number>());
const keys = vi.hoisted(() => [] as string[]);

vi.mock("@upstash/redis", () => ({
  Redis: class {
    pipeline() {
      let key = "";
      const p = {
        incr: (k: string) => { key = k; keys.push(k); store.set(k, (store.get(k) ?? 0) + 1); return p; },
        expire: () => p,
        exec: async () => [store.get(key), 1],
      };
      return p;
    }
  },
}));

beforeEach(() => {
  vi.resetModules();
  store.clear();
  keys.length = 0;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  process.env.FALLBACK_REDIS_REST_URL = "https://backup.example.test";
  process.env.FALLBACK_REDIS_REST_TOKEN = "t";
});

describe("backup Redis", () => {
  it("keeps limiting when only the backup is configured, and keeps the key private", async () => {
    const { allow, POLICIES } = await import("./rate-limit");
    const results: boolean[] = [];
    for (let i = 0; i < POLICIES.submit.requests + 2; i++) results.push(await allow("submit", "ip", "203.0.113.5", "test-pepper-test-pepper-test-pepper-0123", true));
    expect(results.filter(Boolean)).toHaveLength(POLICIES.submit.requests);
    expect(keys[0]).toMatch(/^safevoice:submit:[0-9a-f]{64}:\d+$/);
  });
});
