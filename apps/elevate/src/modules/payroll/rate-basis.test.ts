import { describe, expect, it } from "vitest";
import { basisDefaults, INTERNAL_ALIAS } from "./rate-basis";

describe("basisDefaults", () => {
  const internal = { basis: "per_fte" as const, alias: INTERNAL_ALIAS, fte: null };
  const monthly = { basis: "monthly" as const, alias: null, fte: "1" };

  it("keeps what the rate has while the basis is unchanged", () => {
    expect(basisDefaults(internal, "per_fte")).toEqual({ alias: INTERNAL_ALIAS, fte: "" });
    expect(basisDefaults(monthly, "monthly")).toEqual({ alias: "", fte: "1" });
  });

  it("leaving per FTE counts 0 FTE and drops the suggested alias, whatever its case or spacing", () => {
    expect(basisDefaults(internal, "monthly")).toEqual({ alias: "", fte: "0" });
    expect(basisDefaults({ ...internal, alias: "  internal TEAM " }, "monthly")).toEqual({ alias: "", fte: "0" });
  });

  it("leaving per FTE keeps an alias someone chose", () => {
    expect(basisDefaults({ ...internal, alias: "Operations lead" }, "monthly")).toEqual({ alias: "Operations lead", fte: "0" });
  });

  it("going to per FTE suggests the internal team alias only when there is none", () => {
    expect(basisDefaults(monthly, "per_fte")).toEqual({ alias: INTERNAL_ALIAS, fte: "" });
    expect(basisDefaults({ ...monthly, alias: "QA" }, "per_fte")).toEqual({ alias: "QA", fte: "" });
  });
});
