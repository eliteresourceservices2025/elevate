import { describe, expect, it, vi } from "vitest";
import { requestCode } from "./enroll-code";

const made = async () => ({ ok: true as const, data: { code: "ABCD2345", validForSeconds: 900 } });

describe("requestCode", () => {
  it("counts the 15 minutes on this computer's own clock, however wrong that clock is", async () => {
    const wrongClock = Date.parse("2031-01-01T00:00:00Z");
    expect(await requestCode(made, () => wrongClock)).toEqual({ ok: true, code: "ABCD2345", expiresAt: wrongClock + 900_000 });
  });

  it("passes ELEVATE's own refusal through", async () => {
    expect(await requestCode(async () => ({ ok: false, error: "Ask HR." }))).toEqual({ ok: false, error: "Ask HR." });
  });

  it("says what to do when the request never gets an answer (offline, or a page left open across an update)", async () => {
    const lost = vi.fn(async () => {
      throw new Error("Failed to fetch");
    });
    expect(await requestCode(lost)).toEqual({ ok: false, error: "Could not get a code. Check your internet connection, reload the page and try again." });
  });
});
