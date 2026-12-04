import { describe, expect, it } from "vitest";
import { CONSENT_METHODS, CONSENT_METHOD_LABELS, POOL_SOURCES, POOL_SOURCE_LABELS, POOL_STATUSES, POOL_STATUS_LABELS, hasValidConsent, passedChecks, type PoolStatus } from "./constants";

describe("pool statuses", () => {
  it("are exactly HR's six plus hired and not qualified", () => {
    expect([...POOL_STATUSES]).toEqual(["active_pool", "pending_vr", "pending_portfolio", "pending_system_check", "withdrew", "failed_client_interview", "hired", "not_qualified"]);
  });

  it("each have the wording HR asked for", () => {
    expect(POOL_STATUS_LABELS.active_pool).toBe("Active pool");
    expect(POOL_STATUS_LABELS.pending_vr).toBe("Pending VR");
    expect(POOL_STATUS_LABELS.withdrew).toBe("Application withdrew");
    expect(POOL_STATUS_LABELS.failed_client_interview).toBe("Failed client interview");
    for (const s of POOL_STATUSES) expect(POOL_STATUS_LABELS[s]).toBeTruthy();
  });

  it("sources and consent methods all have labels", () => {
    for (const s of POOL_SOURCES) expect(POOL_SOURCE_LABELS[s]).toBeTruthy();
    for (const m of CONSENT_METHODS) expect(CONSENT_METHOD_LABELS[m]).toBeTruthy();
  });
});

describe("hasValidConsent", () => {
  const now = new Date("2026-12-04T10:00:00Z");
  it("is false with no consent", () => {
    expect(hasValidConsent({ consentAt: null, consentExpiresAt: null }, now)).toBe(false);
  });
  it("is false at the moment consent expires", () => {
    expect(hasValidConsent({ consentAt: new Date("2025-12-04T10:00:00Z"), consentExpiresAt: now }, now)).toBe(false);
  });
  it("is true one millisecond before it expires", () => {
    expect(hasValidConsent({ consentAt: new Date("2025-12-04T10:00:00Z"), consentExpiresAt: new Date(now.getTime() + 1) }, now)).toBe(true);
  });
});

describe("consentDateProblem", () => {
  const at = (iso: string) => new Date(iso);
  it("refuses a day that does not exist", async () => {
    const { consentDateProblem } = await import("./constants");
    expect(consentDateProblem("2026-02-31", at("2026-03-05T10:00:00Z"))).toBe("Choose the date they agreed");
    expect(consentDateProblem("2026-13-01", at("2026-03-05T10:00:00Z"))).toBe("Choose the date they agreed");
  });
  it("allows today and one day ahead (Manila is ahead of Arizona), but not further", async () => {
    const { consentDateProblem } = await import("./constants");
    const now = at("2026-12-04T22:00:00Z");
    expect(consentDateProblem("2026-12-04", now)).toBeNull();
    expect(consentDateProblem("2026-12-05", now)).toBeNull();
    expect(consentDateProblem("2026-12-06", now)).toBe("The date they agreed cannot be in the future.");
  });
  it("judges an old agreement by whether it would still be valid, the same at any time of day", async () => {
    const { consentDateProblem } = await import("./constants");
    // Agreed on 2025-12-05: valid until 2026-12-05 12:00 UTC.
    expect(consentDateProblem("2025-12-05", at("2026-12-04T01:00:00Z"))).toBeNull();
    expect(consentDateProblem("2025-12-05", at("2026-12-04T23:00:00Z"))).toBeNull();
    expect(consentDateProblem("2025-12-04", at("2026-12-04T01:00:00Z"))).toBe("That agreement has already run out (it lasts 12 months). Ask them again.");
    expect(consentDateProblem("2025-12-04", at("2026-12-04T23:00:00Z"))).toBe("That agreement has already run out (it lasts 12 months). Ask them again.");
  });
});

describe("statusSortOrder", () => {
  it("follows the order HR works in", async () => {
    const { statusSortOrder } = await import("./constants");
    expect(statusSortOrder("active_pool")).toBeLessThan(statusSortOrder("pending_vr"));
    expect(statusSortOrder("pending_vr")).toBeLessThan(statusSortOrder("pending_system_check"));
  });
});

describe("pool files", () => {
  it("are resumes, portfolios and video resumes, videos up to 200 MB", async () => {
    const c = await import("./constants");
    expect([...c.POOL_FILE_KINDS]).toEqual(["resume", "portfolio", "video"]);
    expect(c.POOL_FILE_KIND_LABELS).toEqual({ resume: "Resume", portfolio: "Portfolio", video: "Video resume" });
    expect(c.MAX_POOL_VIDEO_BYTES).toBe(200 * 1024 * 1024);
    expect(c.MAX_ACTIVE_FILES_PER_KIND).toBe(10);
  });
});

describe("passedChecks (Active pool means the initial interview and system check are done)", () => {
  const created = { at: new Date("2026-11-01T00:00:00Z"), byName: "Maria Santos" };
  const row = (fromStatus: PoolStatus | null, toStatus: PoolStatus, at: string, byName = "Ana Reyes", note: string | null = null) => ({ fromStatus, toStatus, at: new Date(at), byName, note });

  it("is the first move into Active pool, even if they later left it", () => {
    // Newest first, as the profile reads the history.
    const history = [
      row("active_pool", "hired", "2026-11-20T00:00:00Z"),
      row("pending_system_check", "active_pool", "2026-11-10T00:00:00Z", "Ana Reyes", "Good internet"),
      row("pending_vr", "pending_system_check", "2026-11-05T00:00:00Z"),
    ];
    expect(passedChecks("hired", history, created)).toEqual({ at: new Date("2026-11-10T00:00:00Z"), byName: "Ana Reyes", note: "Good internet" });
  });

  it("is the day they were added when they were added straight to Active pool", () => {
    expect(passedChecks("active_pool", [], created)).toEqual({ at: created.at, byName: "Maria Santos", note: null });
    expect(passedChecks("pending_vr", [row("active_pool", "pending_vr", "2026-11-03T00:00:00Z")], created)).toEqual({ at: created.at, byName: "Maria Santos", note: null });
  });

  it("is null for someone who never reached Active pool", () => {
    expect(passedChecks("pending_vr", [], created)).toBeNull();
    expect(passedChecks("withdrew", [row("pending_vr", "withdrew", "2026-11-03T00:00:00Z")], created)).toBeNull();
  });
});
