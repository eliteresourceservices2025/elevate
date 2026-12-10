import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../actions", () => ({ createEnrollmentCode: vi.fn() }));
vi.mock("@/components/form-dialog", () => ({ FormDialog: ({ label }: { label: string }) => createElement("button", null, label) }));

const { EnrollDialog } = await import("./enroll-dialog");

describe("EnrollDialog", () => {
  it("offers the button to someone on the ELEVATE clock", () => {
    expect(renderToStaticMarkup(createElement(EnrollDialog, { jibbleClock: false }))).toContain("Add this computer");
  });

  it("explains instead of offering a button that would be refused, to someone on the Jibble clock", () => {
    const html = renderToStaticMarkup(createElement(EnrollDialog, { jibbleClock: true }));
    expect(html).not.toContain("<button");
    expect(html).toContain("Your hours come from Jibble");
    expect(html).toContain("Ask HR");
  });
});
