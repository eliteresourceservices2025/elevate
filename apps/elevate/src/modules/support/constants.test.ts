import { describe, expect, it } from "vitest";
import { DEFAULT_SUPPORT_EMAIL } from "./constants";

describe("support constants", () => {
  it("has the agreed address for people who cannot sign in", () => {
    expect(DEFAULT_SUPPORT_EMAIL).toBe("elitehelpdesk@ersva.com");
  });
});
