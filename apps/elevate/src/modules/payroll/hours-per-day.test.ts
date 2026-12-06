import { describe, expect, it } from "vitest";
import { createPayLineSchema, updatePayLineSchema } from "./validators";

// A person's workday on a pay rate is often not a whole number of hours (7.5 for a 7 and a half hour day). The rate forms used to allow
// whole numbers only, so that VA's rate and statement could only say 7 or 8. Invented ids and figures.

const EMP = "11111111-1111-4111-8111-111111111111";
const LINE = "22222222-2222-4222-8222-222222222222";
const create = (hoursPerDay: number) => ({ employeeId: EMP, hoursPerDay, paymentMethod: "remitly", effectiveFrom: "2030-11-01", monthly: "22,000" });
const update = (hoursPerDay: number) => ({ lineKey: LINE, hoursPerDay, paymentMethod: "remitly", effectiveFrom: "2030-11-01", monthly: "22,000", reason: "Raise" });

describe("hours per day on a rate", () => {
  it.each([1, 4, 7, 7.25, 7.5, 7.75, 8, 11.5, 12])("accepts %s, on a new rate and on a change", (hours) => {
    expect(createPayLineSchema.safeParse(create(hours)).success).toBe(true);
    expect(updatePayLineSchema.safeParse(update(hours)).success).toBe(true);
  });

  it("keeps the number the way it was typed (7.5 stays 7.5, never rounded to 7 or 8)", () => {
    const parsed = createPayLineSchema.parse(create(7.5));
    expect(parsed.hoursPerDay).toBe(7.5);
  });

  it.each([0, 0.5, 0.99, 12.25, 13, 7.3, 7.1, 7.333, -8, Number.NaN])("refuses %s", (hours) => {
    expect(createPayLineSchema.safeParse(create(hours)).success).toBe(false);
    expect(updatePayLineSchema.safeParse(update(hours)).success).toBe(false);
  });

  it("tells the person what is allowed when it is not a whole or quarter hour", () => {
    const r = createPayLineSchema.safeParse(create(7.3));
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.map((i) => i.message).join(" ")).toContain("whole or quarter hours");
  });
});
