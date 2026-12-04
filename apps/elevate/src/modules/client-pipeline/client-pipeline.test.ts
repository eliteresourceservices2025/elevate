import { describe, expect, it } from "vitest";
import { filtersToQuery, parsePipelineFilters } from "./filters";
import { daysBetween, followUpReason } from "./follow-up";
import { mapSheetStatus, parseSheet, parseSheetDate, parseVaCount, roleTitleFrom } from "./import/parse";
import { changeStatusSchema, createProspectSchema, formatVaHalves, prospectFields, vaCount } from "./validators";

describe("VA counts", () => {
  it("reads whole numbers and halves as halves", () => {
    expect(vaCount.parse("1")).toBe(2);
    expect(vaCount.parse("0.5")).toBe(1);
    expect(vaCount.parse("2.5")).toBe(5);
    expect(vaCount.parse(3)).toBe(6);
  });
  it("refuses what it cannot read instead of guessing", () => {
    for (const bad of ["3-2", "6-100", "", "0", "-1", "1.25", "abc", "1001"]) expect(parseVaCount(bad)).toBeNull();
  });
  it("formats halves back", () => {
    expect(formatVaHalves(2)).toBe("1");
    expect(formatVaHalves(1)).toBe("0.5");
    expect(formatVaHalves(5)).toBe("2.5");
  });
});

describe("prospect form", () => {
  it("turns blanks into null and a bare domain into an https address", () => {
    const v = prospectFields.parse({ businessName: " Alturo ", contactName: "", address: "", phone: "", email: "", website: "alturo.com", industry: "", timeZone: "", notes: "" });
    expect(v.businessName).toBe("Alturo");
    expect(v.contactName).toBeNull();
    expect(v.website).toBe("https://alturo.com");
    expect(v.timeZone).toBeNull();
    expect(v.vasNeeded).toBeNull();
  });
  it("reads the client's VAs needed as halves, and refuses a range", () => {
    expect(prospectFields.parse({ businessName: "X", vasNeeded: "2.5" }).vasNeeded).toBe(5);
    expect(prospectFields.safeParse({ businessName: "X", vasNeeded: "3-2" }).success).toBe(false);
  });
  it("refuses a non-web address and a bad zone", () => {
    expect(prospectFields.safeParse({ businessName: "X", website: "javascript:alert(1)" }).success).toBe(false);
    expect(prospectFields.safeParse({ businessName: "X", timeZone: "Mars/Base" }).success).toBe(false);
  });
  it("never starts a deal at Placed (placing asks for the VAs)", () => {
    expect(createProspectSchema.safeParse({ businessName: "X", firstDeal: { roleTitle: "VA", vaCount: "1", status: "placed" } }).success).toBe(false);
    expect(createProspectSchema.safeParse({ businessName: "X", firstDeal: { roleTitle: "VA", vaCount: "1", status: "interviewing" } }).success).toBe(true);
  });
  it("needs a business name", () => {
    expect(createProspectSchema.safeParse({ businessName: "  " }).success).toBe(false);
  });
});

describe("status change", () => {
  it("refuses an existing client and a new one together", () => {
    const r = changeStatusSchema.safeParse({ dealId: "11111111-1111-4111-8111-111111111111", status: "placed", clientId: "22222222-2222-4222-8222-222222222222", createClient: true });
    expect(r.success).toBe(false);
  });
});

describe("follow-ups", () => {
  const today = "2026-12-04";
  it("a follow-up date today or earlier is due", () => {
    expect(followUpReason({ status: "contract_sent", statusOn: "2026-12-01", nextFollowUpDate: "2026-12-04" }, today)).toBe("due");
    expect(followUpReason({ status: "contract_sent", statusOn: "2026-12-01", nextFollowUpDate: "2026-12-05" }, today)).toBeNull();
  });
  it("waiting for the contract more than 7 days with no date is stuck", () => {
    expect(followUpReason({ status: "waiting_for_contract", statusOn: "2026-11-27", nextFollowUpDate: null }, today)).toBeNull();
    expect(followUpReason({ status: "waiting_for_contract", statusOn: "2026-11-26", nextFollowUpDate: null }, today)).toBe("stuck");
  });
  it("closed deals never need one", () => {
    expect(followUpReason({ status: "placed", statusOn: "2026-01-01", nextFollowUpDate: "2026-01-02" }, today)).toBeNull();
    expect(followUpReason({ status: "no_longer_interested", statusOn: "2026-01-01", nextFollowUpDate: null }, today)).toBeNull();
  });
  it("counts days", () => expect(daysBetween("2026-11-26", "2026-12-04")).toBe(8));
});

describe("filters", () => {
  it("ignores what it does not know and round-trips", () => {
    const f = parsePipelineFilters({ status: "bogus", sort: "x", view: "board", q: "  alt  uro ", followup: "1", industry: "Healthcare" });
    expect(f).toEqual({ q: "alt uro", status: "open", industry: "Healthcare", followUpOnly: true, sort: "updated", view: "board" });
    expect(filtersToQuery(f)).toEqual({ q: "alt uro", status: undefined, industry: "Healthcare", followup: "1", sort: undefined, view: "board" });
  });
});

describe("spreadsheet import", () => {
  const header = ["Client", "number of VAs", "Status", "Start Date", "VA Hired", "Notes"];
  it("maps the sheet's statuses", () => {
    expect(mapSheetStatus("VA Hired")).toBe("placed");
    expect(mapSheetStatus("No Longer Interested")).toBe("no_longer_interested");
    expect(mapSheetStatus("Waiting on contract")).toBe("waiting_for_contract");
    expect(mapSheetStatus("Interviewing")).toBe("interviewing");
    expect(mapSheetStatus("Negotiating")).toBeNull();
  });
  it("reads US dates", () => {
    expect(parseSheetDate("09/16/2026")).toBe("2026-09-16");
    expect(parseSheetDate("9/21/26")).toBe("2026-09-21");
    expect(parseSheetDate("02/30/2026")).toBeNull();
    expect(parseSheetDate("not ready yet")).toBeNull();
  });
  it("flags rows it cannot read and keeps the rest", () => {
    const parsed = parseSheet([
      header,
      ["Elite Medical", "1", "VA Hired", "09/16/2026", "Jona", "Medical VA with Tebra exp - Full time"],
      ["Alturo", "3-2", "VA Hired", "08/31/2026", "Carla Mae Arciaga , Donna Carla Corderia", "Medical VA – Full-Time (1 position needed)"],
      ["Deus Vult", "6-100", "Interviewing", "", "", "Contract sigend"],
      ["TL", "0.5", "VA Hired", "08/16/2026", "Bryan Polon", ""],
      ["", "", "", "", "", ""],
      ["Steve with Inhouse", "1", "Interviewing", "", "not ready yet", "Spanish speaker Female"],
    ]);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.rows).toHaveLength(5);
    const [elite, alturo, deus, tl, steve] = parsed.rows;
    expect(elite).toMatchObject({ line: 2, vaHalves: 2, status: "placed", startDate: "2026-09-16", flags: [] });
    expect(alturo.flags[0]).toMatchObject({ kind: "va", message: expect.stringMatching(/3-2/) });
    expect(deus.flags[0]).toMatchObject({ kind: "va", message: expect.stringMatching(/6-100/) });
    expect(tl.vaHalves).toBe(1);
    expect(steve).toMatchObject({ line: 7, status: "interviewing", vaNames: "not ready yet", flags: [] });
  });
  it("files a flag by its column, not by the words in the cell", () => {
    const parsed = parseSheet([header, ["Acme", "1", "Pending VAs", "start date TBD", "", ""]]);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.rows[0].flags.map((f) => f.kind)).toEqual(["status", "date"]);
  });
  it("needs the client and status columns", () => {
    expect(parseSheet([["Name", "Count"], ["A", "1"]])).toHaveProperty("error");
  });
  it("makes a short role title from the notes", () => {
    expect(roleTitleFrom("Part Time Translator")).toBe("Part Time Translator");
    expect(roleTitleFrom("")).toBe("VA request");
    expect(roleTitleFrom("x".repeat(81))).toBe("VA request");
  });
});
