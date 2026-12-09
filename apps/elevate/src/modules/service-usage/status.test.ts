import { describe, expect, it } from "vitest";
import { SERVICES, findMetric } from "./catalog";
import { saveLimitSchema, saveManualUsageSchema } from "./validators";
import { daysInMonthUtc, formatAmount, monthKey, projectMonth, usageStatus } from "./status";

const at = (iso: string) => new Date(iso);

describe("usageStatus", () => {
  const base = { limit: 1000, warnPercent: 80, period: "month" as const };
  it("is fine well under the warning level", () => {
    expect(usageStatus({ ...base, value: 100, now: at("2026-12-20T00:00:00Z") }).level).toBe("ok");
  });
  it("warns at the warning level and goes over at the limit", () => {
    expect(usageStatus({ ...base, value: 800, now: at("2026-12-30T00:00:00Z") }).level).toBe("watch");
    expect(usageStatus({ ...base, value: 1000, now: at("2026-12-30T00:00:00Z") }).level).toBe("over");
    expect(usageStatus({ ...base, value: 1500, now: at("2026-12-30T00:00:00Z") }).percent).toBe(150);
  });
  it("warns early when the month is heading over", () => {
    const s = usageStatus({ ...base, value: 400, now: at("2026-12-11T00:00:00Z") });
    expect(s.projectedOver).toBe(true);
    expect(s.level).toBe("watch");
  });
  it("never projects a daily or level figure", () => {
    expect(usageStatus({ ...base, period: "day", value: 90, now: at("2026-12-20T00:00:00Z") }).projected).toBeNull();
    expect(usageStatus({ ...base, period: "now", value: 90, now: at("2026-12-20T00:00:00Z") }).projected).toBeNull();
  });
});

describe("projection and dates", () => {
  it("waits two days before projecting", () => {
    expect(projectMonth(500, at("2026-12-03T00:00:00Z"))).toBe(7750);
    expect(projectMonth(500, at("2026-12-02T12:00:00Z"))).toBeNull();
    expect(projectMonth(0, at("2026-12-20T00:00:00Z"))).toBeNull();
  });
  it("uses the first of the month in UTC as the key", () => {
    expect(monthKey(at("2026-12-09T19:00:00Z"))).toBe("2026-12-01");
    expect(monthKey(at("2027-01-01T00:00:00Z"))).toBe("2027-01-01");
    expect(daysInMonthUtc(at("2026-02-10T00:00:00Z"))).toBe(28);
  });
  it("formats short numbers", () => {
    expect(formatAmount(500000, "commands")).toBe("500,000 commands");
    expect(formatAmount(1.2345, "GB")).toBe("1.23 GB");
  });
});

describe("catalog", () => {
  it("names the services the owner asked for", () => {
    const keys = SERVICES.map((s) => s.key);
    for (const k of ["brevo", "inngest", "upstash", "resend", "supabase", "vercel", "sentry", "cloudflare"]) expect(keys).toContain(k);
  });
  it("has unique keys and positive limits", () => {
    expect(new Set(SERVICES.map((s) => s.key)).size).toBe(SERVICES.length);
    for (const s of SERVICES) {
      expect(new Set(s.metrics.map((m) => m.key)).size).toBe(s.metrics.length);
      for (const m of s.metrics) expect(m.defaultLimit, `${s.key}.${m.key}`).toBeGreaterThan(0);
    }
  });
  it("looks a figure up by name", () => {
    expect(findMetric("upstash", "commands")?.metric.defaultLimit).toBe(500_000);
    expect(findMetric("nope", "x")).toBeNull();
  });
});

describe("validators", () => {
  it("accepts a known figure with sane numbers", () => {
    expect(saveLimitSchema.safeParse({ service: "upstash", metric: "commands", limitValue: 1_000_000, warnPercent: 70 }).success).toBe(true);
    expect(saveManualUsageSchema.safeParse({ service: "sentry", metric: "errors", value: 1200 }).success).toBe(true);
  });
  it("refuses unknown figures, zero limits and silly warning levels", () => {
    expect(saveLimitSchema.safeParse({ service: "x", metric: "y", limitValue: 5, warnPercent: 80 }).success).toBe(false);
    expect(saveLimitSchema.safeParse({ service: "upstash", metric: "commands", limitValue: 0, warnPercent: 80 }).success).toBe(false);
    expect(saveLimitSchema.safeParse({ service: "upstash", metric: "commands", limitValue: 5, warnPercent: 5 }).success).toBe(false);
    expect(saveManualUsageSchema.safeParse({ service: "sentry", metric: "errors", value: -1 }).success).toBe(false);
    // Larger than the database columns hold, and a daily figure (which is measured, never typed).
    expect(saveLimitSchema.safeParse({ service: "upstash", metric: "commands", limitValue: 1_000_000_000_000, warnPercent: 80 }).success).toBe(false);
    expect(saveManualUsageSchema.safeParse({ service: "resend", metric: "emails_day", value: 5 }).success).toBe(false);
  });
});
