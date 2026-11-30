import { describe, expect, it } from "vitest";
import { STAFF_ROLES, allows, dueGroup, evenRanks, rankBetween } from "./rules";

describe("ranks", () => {
  it("puts a new rank between two others, as text", () => {
    const a = rankBetween(null, null)!;
    const b = rankBetween(a, null)!;
    const m = rankBetween(a, b)!;
    expect(a < m && m < b).toBe(true);
    const before = rankBetween(null, a)!;
    expect(before < a).toBe(true);
  });

  it("says there is no room between equal or reversed ranks", () => {
    const a = rankBetween(null, null)!;
    const b = rankBetween(a, null)!;
    expect(rankBetween(a, a)).toBeNull();
    expect(rankBetween(b, a)).toBeNull();
  });

  it("keeps finding room when many cards go to the same spot", () => {
    const a = rankBetween(null, null)!;
    const b = rankBetween(a, null)!;
    let low = a;
    for (let i = 0; i < 200; i++) {
      const next = rankBetween(low, b)!;
      expect(low < next && next < b).toBe(true);
      low = next;
    }
  });

  it("keeps appending and prepending in order", () => {
    let last = rankBetween(null, null)!;
    let first = last;
    for (let i = 0; i < 200; i++) {
      const after = rankBetween(last, null)!;
      const before = rankBetween(null, first)!;
      expect(last < after).toBe(true);
      expect(before < first).toBe(true);
      last = after;
      first = before;
    }
  });

  it("renumbers into even ranks that stay in order and leave room", () => {
    for (const count of [0, 1, 5, 2000]) {
      const ranks = evenRanks(count);
      expect(ranks).toHaveLength(count);
      expect(new Set(ranks).size).toBe(count);
      expect(ranks).toEqual([...ranks].sort());
      for (let i = 1; i < ranks.length; i++) expect(rankBetween(ranks[i - 1], ranks[i])).not.toBeNull();
    }
  });
});

describe("who may do what", () => {
  it("keeps viewers to reading", () => {
    expect(allows("viewer", "read_board")).toBe(true);
    for (const what of ["edit_card", "comment", "tick", "manage_board"] as const) expect(allows("viewer", what)).toBe(false);
  });

  it("lets an assignee who is not a member tick and comment on the card only", () => {
    expect(allows("assignee", "tick")).toBe(true);
    expect(allows("assignee", "comment")).toBe(true);
    for (const what of ["read_board", "edit_card", "manage_board"] as const) expect(allows("assignee", what)).toBe(false);
  });

  it("gives editors the cards and owners the board", () => {
    expect(allows("editor", "edit_card")).toBe(true);
    expect(allows("editor", "manage_board")).toBe(false);
    for (const what of ["read_board", "edit_card", "comment", "tick", "manage_board"] as const) expect(allows("owner", what)).toBe(true);
  });

  it("counts everyone but contractors as staff", () => {
    expect([...STAFF_ROLES].sort()).toEqual(["executive", "hr_admin", "recruiter", "super_admin", "team_lead"]);
  });
});

describe("due groups", () => {
  it("sorts a due date against today", () => {
    expect(dueGroup("2026-11-27", "2026-11-28")).toBe("overdue");
    expect(dueGroup("2026-11-28", "2026-11-28")).toBe("today");
    expect(dueGroup("2026-12-05", "2026-11-28")).toBe("this_week");
    expect(dueGroup("2026-12-06", "2026-11-28")).toBe("later");
    expect(dueGroup(null, "2026-11-28")).toBe("no_date");
  });
});
