import { describe, expect, it } from "vitest";
import { checkChain, hashKey, isQuotaError, memoryAllow, type BreakerState, type Tier } from "./rate-limit-chain";

const ok = (name: string, allowed = true): Tier => ({ name, check: async () => allowed });
const failing = (name: string, message: string): Tier => ({ name, check: async () => { throw new Error(message); } });

describe("rate limiter backup chain", () => {
  it("uses the first tier that answers", async () => {
    const r = await checkChain([ok("upstash"), ok("backup")], "login", "k", new Map());
    expect(r).toEqual({ allowed: true, tier: "upstash" });
  });

  it("passes a refusal through (a refusal is an answer, not a failure)", async () => {
    const r = await checkChain([ok("upstash", false), ok("backup")], "login", "k", new Map());
    expect(r).toEqual({ allowed: false, tier: "upstash" });
  });

  it("falls to the next tier when Upstash is over its quota, and skips it until the cooldown ends", async () => {
    let calls = 0;
    const upstash: Tier = { name: "upstash", check: async () => { calls++; throw new Error("ERR max requests limit exceeded"); } };
    const state: BreakerState = new Map();
    let t = 1000;
    const now = () => t;
    expect((await checkChain([upstash, ok("postgres")], "login", "k", state, now))?.tier).toBe("postgres");
    expect((await checkChain([upstash, ok("postgres")], "login", "k", state, now))?.tier).toBe("postgres");
    expect(calls).toBe(1);
    t += 31 * 60 * 1000;
    await checkChain([upstash, ok("postgres")], "login", "k", state, now);
    expect(calls).toBe(2);
  });

  it("treats a slow tier as down", async () => {
    const slow: Tier = { name: "backup", check: () => new Promise(() => {}) };
    const r = await checkChain([slow, ok("postgres")], "login", "k", new Map(), Date.now, 20);
    expect(r?.tier).toBe("postgres");
  });

  it("returns null when every tier fails, and always tries the last resort", async () => {
    const pg: Tier = { ...failing("postgres", "db down"), alwaysTry: true };
    const state: BreakerState = new Map();
    expect(await checkChain([failing("upstash", "x"), pg], "login", "k", state)).toBeNull();
    const healed: Tier = { name: "postgres", alwaysTry: true, check: async () => true };
    expect((await checkChain([failing("upstash", "x"), healed], "login", "k", state))?.tier).toBe("postgres");
  });

  it("recognises quota messages", () => {
    expect(isQuotaError(new Error("max daily request limit exceeded"))).toBe(true);
    expect(isQuotaError(new Error("fetch failed"))).toBe(false);
  });

  it("counts in memory without touching anything else, and resets in a new window", () => {
    expect([1, 2, 3, 4].map(() => memoryAllow("presence", "u1", 3, 600, 1000))).toEqual([true, true, true, false]);
    expect(memoryAllow("presence", "u2", 3, 600, 1000)).toBe(true);
    expect(memoryAllow("presence", "u1", 3, 600, 1000 + 601_000)).toBe(true);
  });

  it("hashes keys so no address or email is stored in plain text", () => {
    const h = hashKey("login", "203.0.113.5:a@example.com");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain("example");
  });
});
