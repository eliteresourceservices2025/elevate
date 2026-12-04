import { describe, expect, it } from "vitest";
import { CONSENT_METHODS, CONSENT_METHOD_LABELS, POOL_SOURCES, POOL_SOURCE_LABELS, POOL_STATUSES, POOL_STATUS_LABELS, hasValidConsent } from "./constants";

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
