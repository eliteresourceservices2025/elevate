import { describe, expect, it } from "vitest";
import {
  CATEGORIES,
  CATEGORY_INFO,
  DEFAULT_TARGET_HOURS,
  defaultPriority,
  isOverdue,
  needsScreenshot,
  needsWorkDate,
  replyDueAt,
  replyDueText,
  routeFor,
  statusAfterRequesterReply,
  ticketRef,
} from "./rules";

describe("support ticket rules", () => {
  it("names the six categories with the agreed tiles", () => {
    expect(CATEGORIES.map((c) => CATEGORY_INFO[c].label)).toEqual(["My hours", "Time tracker app", "Device", "Internet or power", "Sign-in", "Other"]);
    expect(CATEGORY_INFO.hours.hint).toBe("Clock-in, breaks, missing hours");
    expect(CATEGORY_INFO.tracker_app.hint).toBe("ELEVATE Tracker or Jibble not working");
  });

  it("routes hours and outages to the lead, the rest to the desk", () => {
    expect(CATEGORIES.filter((c) => routeFor(c) === "lead")).toEqual(["hours", "internet_power"]);
    expect(CATEGORIES.filter((c) => routeFor(c) === "desk")).toEqual(["tracker_app", "device", "sign_in", "other"]);
  });

  it("says which categories need a screenshot and a day", () => {
    expect(CATEGORIES.filter(needsScreenshot)).toEqual(["hours", "tracker_app", "device", "internet_power"]);
    expect(CATEGORIES.filter(needsWorkDate)).toEqual(["hours", "internet_power"]);
  });

  it("starts sign-in and outages as high", () => {
    expect(defaultPriority("sign_in")).toBe("high");
    expect(defaultPriority("internet_power")).toBe("high");
    expect(defaultPriority("device")).toBe("normal");
  });

  it("counts reply targets in calendar hours", () => {
    expect(DEFAULT_TARGET_HOURS).toEqual({ low: 72, normal: 24, high: 4, urgent: 1 });
    expect(replyDueAt(new Date("2026-11-27T00:00:00Z"), "urgent", DEFAULT_TARGET_HOURS).toISOString()).toBe("2026-11-27T01:00:00.000Z");
    expect(replyDueAt(new Date("2026-11-27T00:00:00Z"), "low", DEFAULT_TARGET_HOURS).toISOString()).toBe("2026-11-30T00:00:00.000Z");
  });

  it("is overdue only while a first reply is still owed", () => {
    const base = { firstRepliedAt: null, firstReplyDueAt: new Date(0) };
    expect(isOverdue({ ...base, status: "new" }, new Date())).toBe(true);
    expect(isOverdue({ ...base, status: "open" }, new Date())).toBe(true);
    for (const status of ["waiting_on_requester", "resolved", "closed"] as const) expect(isOverdue({ ...base, status }, new Date())).toBe(false);
    expect(isOverdue({ ...base, status: "open", firstRepliedAt: new Date(1) }, new Date())).toBe(false);
    expect(isOverdue({ ...base, status: "new", firstReplyDueAt: new Date(Date.now() + 60_000) }, new Date())).toBe(false);
  });

  it("reopens on a reply from the requester, but never a closed ticket", () => {
    expect(statusAfterRequesterReply("waiting_on_requester")).toBe("open");
    expect(statusAfterRequesterReply("resolved")).toBe("open");
    expect(statusAfterRequesterReply("new")).toBe("new");
    expect(statusAfterRequesterReply("open")).toBe("open");
    expect(statusAfterRequesterReply("closed")).toBeNull();
  });

  it("writes the reference", () => {
    expect(ticketRef(1001)).toBe("HD-1001");
    expect(ticketRef(7)).toBe("HD-0007");
  });
});

describe("the reply due column", () => {
  const now = new Date("2026-11-27T12:00:00Z");
  const t = (due: string, extra: Partial<{ status: "new" | "open" | "waiting_on_requester" | "resolved"; firstRepliedAt: Date }> = {}) =>
    replyDueText({ status: extra.status ?? "new", firstRepliedAt: extra.firstRepliedAt ?? null, firstReplyDueAt: new Date(due) }, now);

  it("says how late or how soon, and nothing when no reply is owed", () => {
    expect(t("2026-11-27T11:40:00Z")).toBe("Overdue 20m");
    expect(t("2026-11-27T09:55:00Z")).toBe("Overdue 2h 5m");
    expect(t("2026-11-24T12:00:00Z")).toBe("Overdue 3d");
    expect(t("2026-11-27T14:10:00Z")).toBe("in 2h 10m");
    expect(t("2026-11-30T12:00:00Z")).toBe("in 3d");
    expect(t("2026-11-27T11:00:00Z", { firstRepliedAt: now })).toBe("Replied");
    expect(t("2026-11-27T11:00:00Z", { status: "waiting_on_requester" })).toBe("—");
  });
});
