import { describe, expect, it } from "vitest";
import { replayClock, type Break } from "./clock";
import { breakChoices } from "./break-pieces";

const ms = (hhmm: string) => Date.parse(`2026-12-08T${hhmm}:00Z`);
const brk = (start: string, end: string | null, planned: number | null, piece: number | null = null): Break => ({ startAt: ms(start), endAt: end === null ? null : ms(end), plannedMinutes: planned, pieceMinutes: piece });
const NOW = ms("16:00");
const choices = (breaks: Break[], leftMinutes: number) => breakChoices({ breaks, leftMinutes, nowMs: NOW }).map((c) => [c.minutes, c.allowedMinutes, c.resumes]);

describe("breakChoices: an unfinished break is finished first", () => {
  it("offers 15, 30 and 60 fresh when nothing has been taken", () => {
    expect(choices([], 60)).toEqual([[15, 15, false], [30, 30, false], [60, 60, false]]);
  });

  it("offers only the unused minutes of a 15 after 5 were used, and a fresh 30", () => {
    expect(choices([brk("10:00", "10:05", 15)], 55)).toEqual([[15, 10, true], [30, 30, false]]);
  });

  it("keeps counting down the same piece over several parts", () => {
    expect(choices([brk("10:00", "10:05", 15), brk("11:00", "11:03", 10, 15)], 52)).toEqual([[15, 7, true], [30, 30, false]]);
  });

  it("starts a new 15 once the piece is used up", () => {
    expect(choices([brk("10:00", "10:05", 15), brk("11:00", "11:10", 10, 15)], 45)).toEqual([[15, 15, false], [30, 30, false]]);
  });

  it("treats a piece that ran over as finished", () => {
    expect(choices([brk("10:00", "10:18", 15)], 42)).toEqual([[15, 15, false], [30, 30, false]]);
  });

  it("lets a person with a 15 minute day take the rest of it", () => {
    expect(choices([brk("10:00", "10:05", 15)], 10)).toEqual([[15, 10, true]]);
  });

  it("keeps each length's leftover apart", () => {
    expect(choices([brk("10:00", "10:05", 15), brk("11:00", "11:15", 30)], 40)).toEqual([[15, 10, true], [30, 15, true]]);
  });

  it("never offers more than the day has left", () => {
    expect(choices([brk("10:00", "10:05", 30)], 8)).toEqual([[30, 8, true]]);
    expect(choices([], 0)).toEqual([]);
  });

  it("rounds to whole minutes, so a few seconds either way changes nothing", () => {
    const part: Break = { startAt: ms("10:00"), endAt: ms("10:05") + 20_000, plannedMinutes: 15 };
    expect(choices([part], 55)).toEqual([[15, 10, true], [30, 30, false]]);
  });

  it("ignores old open-ended breaks", () => {
    expect(choices([brk("10:00", "10:05", null)], 55)).toEqual([[15, 15, false], [30, 30, false]]);
  });
});

describe("replayClock keeps the piece a break belongs to", () => {
  it("carries the piece length beside the allowed minutes", () => {
    const replay = replayClock([
      { type: "clock_in", at: ms("09:00") },
      { type: "break_start", at: ms("10:00"), plannedBreakMinutes: 10, breakPieceMinutes: 15 },
    ]);
    expect(replay.sessions[0].breaks[0]).toMatchObject({ plannedMinutes: 10, pieceMinutes: 15 });
  });
});
