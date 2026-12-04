import { describe, expect, it } from "vitest";
import { MAX_SHARE_PEOPLE, SHARE_DEFAULT_DAYS, isShareToken, shareExpiry, shareProblem, shareState } from "./constants";
import { extendShareSchema, shareItemsSchema, shareResponseSchema, shareSchema } from "./validators";

const now = new Date("2026-12-04T10:00:00Z");
const ok = { status: "active_pool" as const, archivedAt: null, anonymizedAt: null, consentAt: new Date("2026-11-01T00:00:00Z"), consentExpiresAt: new Date("2027-11-01T00:00:00Z") };

describe("shareProblem", () => {
  it("lets someone with valid consent in an open status be shared", () => {
    expect(shareProblem(ok, now)).toBeNull();
    expect(shareProblem({ ...ok, status: "failed_client_interview" }, now)).toBeNull();
  });
  it("refuses missing or expired consent", () => {
    expect(shareProblem({ ...ok, consentAt: null, consentExpiresAt: null }, now)).toBe("no_consent");
    expect(shareProblem({ ...ok, consentExpiresAt: new Date("2026-12-01T00:00:00Z") }, now)).toBe("no_consent");
  });
  it("refuses archived, erased and closed people", () => {
    expect(shareProblem({ ...ok, archivedAt: now }, now)).toBe("archived");
    expect(shareProblem({ ...ok, anonymizedAt: now, archivedAt: now }, now)).toBe("archived");
    for (const status of ["withdrew", "hired", "not_qualified"] as const) expect(shareProblem({ ...ok, status }, now)).toBe("closed");
  });
});

describe("tokens and life", () => {
  it("accepts only the 43-character base64url shape", () => {
    expect(isShareToken("a".repeat(43))).toBe(true);
    expect(isShareToken("A-_9".repeat(10) + "abc")).toBe(true);
    expect(isShareToken("a".repeat(42))).toBe(false);
    expect(isShareToken("a".repeat(44))).toBe(false);
    expect(isShareToken("a".repeat(42) + "/")).toBe(false);
    expect(isShareToken(undefined)).toBe(false);
  });
  it("runs a number of whole days from now", () => {
    expect(shareExpiry(now, SHARE_DEFAULT_DAYS).toISOString()).toBe("2026-12-18T10:00:00.000Z");
  });
  it("names the state", () => {
    expect(shareState({ revokedAt: null, expiresAt: new Date("2026-12-05T00:00:00Z") }, now)).toBe("active");
    expect(shareState({ revokedAt: null, expiresAt: new Date("2026-12-04T09:00:00Z") }, now)).toBe("expired");
    expect(shareState({ revokedAt: now, expiresAt: new Date("2026-12-05T00:00:00Z") }, now)).toBe("off");
  });
});

describe("share validators", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  it("needs a title and keeps days between 1 and 90", () => {
    expect(shareSchema.safeParse({ title: "", showContact: true, days: 14, applicantIds: [id] }).success).toBe(false);
    expect(shareSchema.safeParse({ title: "Med VA for Acme", showContact: true, days: 0, applicantIds: [id] }).success).toBe(false);
    expect(shareSchema.safeParse({ title: "Med VA for Acme", showContact: true, days: 91, applicantIds: [id] }).success).toBe(false);
    const p = shareSchema.parse({ title: " Med VA ", showContact: false, days: "14", clientId: "", applicantIds: [id] });
    expect(p).toMatchObject({ title: "Med VA", days: 14, clientId: undefined });
  });
  it("caps people per link", () => {
    const many = Array.from({ length: MAX_SHARE_PEOPLE + 1 }, () => id);
    expect(shareItemsSchema.safeParse({ shareId: id, applicantIds: many }).success).toBe(false);
    expect(shareItemsSchema.safeParse({ shareId: id, applicantIds: [] }).success).toBe(false);
  });
  it("extends by 1 to 90 days", () => {
    expect(extendShareSchema.safeParse({ id, days: 14 }).success).toBe(true);
    expect(extendShareSchema.safeParse({ id, days: 120 }).success).toBe(false);
  });
  it("takes a client's answer with an optional note and name", () => {
    expect(shareResponseSchema.parse({ applicantId: id, decision: "interview" })).toMatchObject({ decision: "interview" });
    expect(shareResponseSchema.safeParse({ applicantId: id, decision: "maybe" }).success).toBe(false);
    expect(shareResponseSchema.safeParse({ applicantId: id, decision: "not_fit", note: "x".repeat(1001) }).success).toBe(false);
    expect(shareResponseSchema.parse({ applicantId: id, decision: "not_fit", note: "  ", name: " " })).toMatchObject({ note: undefined, name: undefined });
  });
});
