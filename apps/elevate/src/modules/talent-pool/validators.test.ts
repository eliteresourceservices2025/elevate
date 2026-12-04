import { describe, expect, it } from "vitest";
import { applicantSchema, consentSchema, folderSchema } from "./validators";

const base = { fullName: "Maria Santos", email: "Maria.Santos@Example.com" };

describe("applicantSchema", () => {
  it("lower-cases and trims the email", () => {
    const r = applicantSchema.parse({ ...base, email: "  Maria.Santos@Example.com " });
    expect(r.email).toBe("maria.santos@example.com");
  });
  it("treats a blank email as none", () => {
    expect(applicantSchema.parse({ ...base, email: "" }).email).toBeUndefined();
  });
  it("refuses a bad email", () => {
    expect(applicantSchema.safeParse({ ...base, email: "not-an-email" }).success).toBe(false);
  });
  it("refuses a one-letter name", () => {
    expect(applicantSchema.safeParse({ ...base, fullName: "A" }).success).toBe(false);
  });
  it("refuses an unknown status or source", () => {
    expect(applicantSchema.safeParse({ ...base, status: "maybe" }).success).toBe(false);
    expect(applicantSchema.safeParse({ ...base, source: "tiktok" }).success).toBe(false);
  });
  it("accepts available as yes, no or not asked", () => {
    expect(applicantSchema.parse({ ...base, available: null }).available).toBeNull();
    expect(applicantSchema.parse({ ...base, available: false }).available).toBe(false);
  });
});

describe("folderSchema", () => {
  it("refuses slashes", () => {
    expect(folderSchema.safeParse({ name: "a/b" }).success).toBe(false);
    expect(folderSchema.safeParse({ name: "a\\b" }).success).toBe(false);
  });
  it("trims the name", () => {
    expect(folderSchema.parse({ name: "  Medical VA " }).name).toBe("Medical VA");
  });
});

describe("consentSchema", () => {
  it("refuses an unknown method", () => {
    expect(consentSchema.safeParse({ applicantId: "11111111-1111-4111-8111-111111111111", method: "telepathy", at: "2026-12-01" }).success).toBe(false);
  });
});

describe("requestPoolFileSchema", () => {
  const ok = { applicantId: "11111111-1111-4111-8111-111111111111", kind: "resume", fileName: "cv.pdf", mimeType: "application/pdf", sizeBytes: 1000 };
  it("accepts a file request and refuses an unknown kind or an empty file", async () => {
    const { requestPoolFileSchema, poolFileIdSchema } = await import("./validators");
    expect(requestPoolFileSchema.safeParse(ok).success).toBe(true);
    expect(requestPoolFileSchema.safeParse({ ...ok, kind: "selfie" }).success).toBe(false);
    expect(requestPoolFileSchema.safeParse({ ...ok, sizeBytes: 0 }).success).toBe(false);
    expect(poolFileIdSchema.safeParse({ id: "nope" }).success).toBe(false);
  });
});
