import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

// Real-database test of the last-resort limiter: counters in Postgres when Upstash and the backup Redis are both unavailable.

const { db } = await import("@/lib/db");
const { postgresAllow } = await import("@/lib/rate-limit-postgres");
const { hashKey } = await import("@/lib/rate-limit-chain");

describe("Postgres rate-limit counters", () => {
  it("allows up to the limit, then refuses", async () => {
    const key = randomUUID();
    const results: boolean[] = [];
    for (let i = 0; i < 5; i++) results.push(await postgresAllow("login", key, 3, 600));
    expect(results).toEqual([true, true, true, false, false]);
  });

  it("counts each key on its own", async () => {
    const a = randomUUID();
    const b = randomUUID();
    expect(await postgresAllow("login", a, 1, 600)).toBe(true);
    expect(await postgresAllow("login", a, 1, 600)).toBe(false);
    expect(await postgresAllow("login", b, 1, 600)).toBe(true);
  });

  it("cannot be raced past the limit", async () => {
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 12 }, () => postgresAllow("login", key, 5, 600)));
    expect(results.filter(Boolean)).toHaveLength(5);
  });

  it("starts a fresh count in a new window", async () => {
    const key = randomUUID();
    expect(await postgresAllow("login", key, 1, 600)).toBe(true);
    expect(await postgresAllow("login", key, 1, 600)).toBe(false);
    await db.execute(sql`update ops.rate_limit_counters set window_start = window_start - interval '1 hour' where key = ${hashKey("login", key)}`);
    expect(await postgresAllow("login", key, 1, 600)).toBe(true);
  });
});
