import { describe, expect, it } from "vitest";
import { FOLLOW_UP_ABOUT, FOLLOW_UP_ABOUT_LABELS, FOLLOW_UP_CHANNELS, FOLLOW_UP_CHANNEL_LABELS, POOL_EVENT_KINDS, POOL_EVENT_KIND_LABELS, POOL_OUTCOMES, POOL_OUTCOME_LABELS, eventTimeProblem, followUpDayProblem, isOpenOutcome, outcomesFor } from "./constants";
import { eventSchema, followUpSchema, outcomeSchema } from "./validators";

const ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-04T18:00:00Z");

describe("interview outcomes", () => {
  it("interviews end in pass or fail, system checks in an SC result, and every kind can be confirmed, missed, moved or cancelled", () => {
    const common = ["scheduled", "confirmed", "no_show", "rescheduled", "cancelled"];
    expect(outcomesFor("initial_interview")).toEqual([...common, "pass", "fail"]);
    expect(outcomesFor("client_interview")).toEqual([...common, "pass", "fail"]);
    expect(outcomesFor("system_check")).toEqual([...common, "sc_pass", "sc_needs_upgrade", "sc_mac"]);
  });
  it("only scheduled and confirmed are still open", () => {
    expect(POOL_OUTCOMES.filter(isOpenOutcome)).toEqual(["scheduled", "confirmed"]);
  });
  it("everything has a label", () => {
    for (const k of POOL_EVENT_KINDS) expect(POOL_EVENT_KIND_LABELS[k]).toBeTruthy();
    for (const o of POOL_OUTCOMES) expect(POOL_OUTCOME_LABELS[o]).toBeTruthy();
    for (const a of FOLLOW_UP_ABOUT) expect(FOLLOW_UP_ABOUT_LABELS[a]).toBeTruthy();
    for (const c of FOLLOW_UP_CHANNELS) expect(FOLLOW_UP_CHANNEL_LABELS[c]).toBeTruthy();
  });
});

describe("eventTimeProblem", () => {
  it("accepts a time within a year either way", () => {
    expect(eventTimeProblem(new Date("2027-06-01T15:00:00Z"), NOW)).toBeNull();
    expect(eventTimeProblem(new Date("2026-01-10T15:00:00Z"), NOW)).toBeNull();
  });
  it("refuses one more than a year away", () => {
    expect(eventTimeProblem(new Date("2028-01-10T15:00:00Z"), NOW)).toMatch(/year/);
    expect(eventTimeProblem(new Date("2025-11-01T15:00:00Z"), NOW)).toMatch(/year/);
  });
});

describe("followUpDayProblem", () => {
  it("accepts today, tomorrow (Manila is ahead) and a day in the past year", () => {
    expect(followUpDayProblem("2026-12-04", NOW)).toBeNull();
    expect(followUpDayProblem("2026-12-05", NOW)).toBeNull();
    expect(followUpDayProblem("2026-01-15", NOW)).toBeNull();
  });
  it("refuses a later day, a day over a year back, and a day that does not exist", () => {
    expect(followUpDayProblem("2026-12-07", NOW)).toMatch(/future/);
    expect(followUpDayProblem("2025-11-01", NOW)).toMatch(/year/);
    expect(followUpDayProblem("2026-02-30", NOW)).toMatch(/Choose/);
  });
});

describe("eventSchema", () => {
  const base = { applicantId: ID, kind: "system_check", startsAt: "2026-12-05T09:30", minutes: 30 };
  it("takes a local date and time and a length", () => {
    expect(eventSchema.parse(base)).toMatchObject({ kind: "system_check", startsAt: "2026-12-05T09:30", minutes: 30 });
  });
  it("refuses a malformed time and a length outside 5 to 480 minutes", () => {
    expect(eventSchema.safeParse({ ...base, startsAt: "2026-12-05 9:30" }).success).toBe(false);
    expect(eventSchema.safeParse({ ...base, minutes: 4 }).success).toBe(false);
    expect(eventSchema.safeParse({ ...base, minutes: 481 }).success).toBe(false);
  });
  it("keeps a client only on a client interview", () => {
    expect(eventSchema.safeParse({ ...base, clientId: ID }).success).toBe(false);
    expect(eventSchema.safeParse({ ...base, kind: "client_interview", clientId: ID }).success).toBe(true);
  });
  it("treats blank optional fields as none", () => {
    expect(eventSchema.parse({ ...base, interviewerUserId: "", clientId: "", location: " " })).toMatchObject({ interviewerUserId: undefined, clientId: undefined, location: undefined });
  });
});

describe("outcomeSchema and followUpSchema", () => {
  it("refuses an unknown outcome and a long remark", () => {
    expect(outcomeSchema.safeParse({ eventId: ID, outcome: "maybe" }).success).toBe(false);
    expect(outcomeSchema.safeParse({ eventId: ID, outcome: "pass", remark: "x".repeat(501) }).success).toBe(false);
    expect(outcomeSchema.parse({ eventId: ID, outcome: "pass", remark: "" }).remark).toBeUndefined();
  });
  it("needs what it was about and how", () => {
    expect(followUpSchema.safeParse({ applicantId: ID, about: "vr" }).success).toBe(false);
    expect(followUpSchema.parse({ applicantId: ID, about: "vr", channel: "whatsapp", on: "" })).toMatchObject({ about: "vr", channel: "whatsapp", on: undefined });
  });
});
