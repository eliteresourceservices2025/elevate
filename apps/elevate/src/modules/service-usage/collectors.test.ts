import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: { execute: vi.fn(async () => [{ gb: "1.5" }]) } }));
const turn = vi.hoisted(() => ({ value: { state: "off" } as unknown }));
vi.mock("@/modules/calls/cloudflare-usage", () => ({ fetchTurnUsage: vi.fn(async () => turn.value) }));

const { readSentryErrors, readCallMediaGb, readBrevoEmails } = await import("./collectors");
const NOW = new Date("2026-12-09T12:00:00Z");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  turn.value = { state: "off" };
});

describe("Sentry error count", () => {
  it("asks to be connected, and says how, when the token or slug is missing", async () => {
    expect(await readSentryErrors(NOW)).toMatchObject({ state: "off", reason: expect.stringContaining("SENTRY_AUTH_TOKEN") });
  });
  it("adds up the accepted errors of every project from the first of the month", async () => {
    vi.stubEnv("SENTRY_AUTH_TOKEN", "t0ken");
    vi.stubEnv("SENTRY_ORG_SLUG", "ers-org");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ projects: [{ stats: [{ totals: { "sum(quantity)": 120 } }] }, { stats: [{ totals: { "sum(quantity)": 30 } }, { totals: {} }, { outcomes: { accepted: 7, filtered: 90 }, totals: { "sum(quantity)": 97 } }] }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await readSentryErrors(NOW)).toEqual({ state: "ok", value: 157 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/organizations/ers-org/stats-summary/");
    expect(url).toContain("start=2026-12-01T00%3A00%3A00Z");
    expect(url).toContain("category=error");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer t0ken");
  });
  it("says so plainly when Sentry refuses the token or answers oddly, without echoing anything", async () => {
    vi.stubEnv("SENTRY_AUTH_TOKEN", "t0ken");
    vi.stubEnv("SENTRY_ORG_SLUG", "ers-org");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("secret body", { status: 403 })));
    const refused = await readSentryErrors(NOW);
    expect(refused).toMatchObject({ state: "error", reason: expect.stringContaining("org:read") });
    expect(JSON.stringify(refused)).not.toContain("secret");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ nope: true }), { status: 200 })));
    expect(await readSentryErrors(NOW)).toMatchObject({ state: "error" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network"); }));
    expect(await readSentryErrors(NOW)).toMatchObject({ state: "error" });
  });
  it("never accepts a slug that could change the address", async () => {
    vi.stubEnv("SENTRY_AUTH_TOKEN", "t0ken");
    vi.stubEnv("SENTRY_ORG_SLUG", "x/../../evil");
    expect((await readSentryErrors(NOW)).state).toBe("off");
  });
});

describe("Cloudflare call media", () => {
  it("uses Cloudflare's own traffic when it can be read", async () => {
    turn.value = { state: "ok", egressGb: 12.5, ingressGb: 3 };
    expect(await readCallMediaGb(NOW)).toEqual({ state: "ok", value: 12.5, origin: "api" });
  });
  it("falls back to our own estimate when Cloudflare is not connected or fails", async () => {
    expect(await readCallMediaGb(NOW)).toEqual({ state: "ok", value: 1.5 });
    turn.value = { state: "error", reason: "x" };
    expect(await readCallMediaGb(NOW)).toEqual({ state: "ok", value: 1.5 });
  });
});

describe("Brevo email count", () => {
  it("uses Brevo's own report for today and for the month when the key is set", async () => {
    vi.stubEnv("BREVO_API_KEY", "xkeysib-test");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ requests: 42, delivered: 40 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await readBrevoEmails("day", NOW)).toEqual({ state: "ok", value: 42, origin: "api" });
    await readBrevoEmails("month", NOW);
    const [dayUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const [monthUrl] = fetchMock.mock.calls[1] as unknown as [string];
    expect(dayUrl).toContain("startDate=2026-12-09&endDate=2026-12-09");
    expect(monthUrl).toContain("startDate=2026-12-01&endDate=2026-12-09");
    expect((init.headers as Record<string, string>)["api-key"]).toBe("xkeysib-test");
  });
  it("falls back to ELEVATE's own count when there is no key, Brevo refuses, or the answer is odd", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect((await readBrevoEmails("day", NOW)).state).not.toBe("error");
    expect(fetchMock).not.toHaveBeenCalled();
    vi.stubEnv("BREVO_API_KEY", "xkeysib-test");
    fetchMock.mockResolvedValueOnce(new Response("no", { status: 401 }));
    const refused = await readBrevoEmails("day", NOW);
    expect(JSON.stringify(refused)).not.toContain("xkeysib");
    expect(refused).not.toMatchObject({ origin: "api" });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ requests: "many" }), { status: 200 }));
    expect(await readBrevoEmails("day", NOW)).not.toMatchObject({ origin: "api" });
  });
});
