import { describe, expect, it } from "vitest";
import { splitQuestion } from "./confirm-dialog";

describe("splitQuestion", () => {
  it("makes the first sentence the title and the rest the explanation", () => {
    expect(splitQuestion("Archive this template? Offers already sent are not affected.")).toEqual({ title: "Archive this template?", description: "Offers already sent are not affected." });
    expect(splitQuestion("Delete it. This cannot be undone. Are you sure?")).toEqual({ title: "Delete it.", description: "This cannot be undone. Are you sure?" });
  });
  it("splits at a line break too", () => {
    expect(splitQuestion("Remove the picture?\nThe old one is gone.")).toEqual({ title: "Remove the picture?", description: "The old one is gone." });
  });
  it("keeps a single sentence, or one with no end mark, as the title", () => {
    expect(splitQuestion("  Discard what you wrote?  ")).toEqual({ title: "Discard what you wrote?", description: "" });
    expect(splitQuestion("Continue without saving")).toEqual({ title: "Continue without saving", description: "" });
  });
  it("does not cut a name in two", () => {
    expect(splitQuestion('Archive the project "Acme Inc. Support"? People can no longer pick it.')).toEqual({ title: 'Archive the project "Acme Inc. Support"?', description: "People can no longer pick it." });
    expect(splitQuestion('Remove "St. Patrick. Day" from the calendar?')).toEqual({ title: 'Remove "St. Patrick. Day" from the calendar?', description: "" });
    expect(splitQuestion("Sign out this computer of Juan D. Cruz Jr. now? The app stops at once.")).toEqual({ title: "Sign out this computer of Juan D. Cruz Jr. now?", description: "The app stops at once." });
  });
  it("does not split inside a file name or a number", () => {
    expect(splitQuestion('Archive "scan.pdf"? The file is kept.')).toEqual({ title: 'Archive "scan.pdf"?', description: "The file is kept." });
    expect(splitQuestion("Set 1.5 hours? It starts today.")).toEqual({ title: "Set 1.5 hours?", description: "It starts today." });
  });
});
