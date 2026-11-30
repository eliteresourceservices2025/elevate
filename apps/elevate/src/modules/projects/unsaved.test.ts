import { describe, expect, it } from "vitest";
import { afterRefresh, dropped, shownWith, started, stored, type Unsaved } from "./unsaved";

type Patch = { dueDate: string | null };
const card = { id: "a", title: "A", dueDate: "2026-12-01" };
const none: Unsaved<Patch> = {};

describe("changes shown before the server has answered", () => {
  it("keeps showing a change when the page's data arrives while it is still being saved", () => {
    const saving = started(none, "a", { dueDate: "2026-12-05" });
    expect(shownWith(afterRefresh(saving), card)).toEqual({ ...card, dueDate: "2026-12-05" });
  });

  it("hands over to the server's data at the first refresh after it was stored", () => {
    const done = stored(started(none, "a", { dueDate: "2026-12-05" }), "a");
    expect(shownWith(done, card).dueDate).toBe("2026-12-05"); // until the new data arrives
    expect(shownWith(afterRefresh(done), card)).toEqual(card);
  });

  it("goes back at once when it was refused or never arrived, and leaves other cards alone", () => {
    const two = started(started(none, "a", { dueDate: "2026-12-05" }), "b", { dueDate: null });
    const left = dropped(two, "a");
    expect(shownWith(left, card)).toEqual(card);
    expect(shownWith(left, { ...card, id: "b" }).dueDate).toBeNull();
  });
});
