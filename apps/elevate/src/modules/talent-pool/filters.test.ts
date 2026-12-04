import { describe, expect, it } from "vitest";
import { EMPTY_POOL_FILTERS, isFiltering, parsePoolFilters, poolFiltersToQuery } from "./filters";

describe("parsePoolFilters", () => {
  it("turns anything unknown into no filter", () => {
    expect(parsePoolFilters({ status: "bogus", source: "tiktok", folder: "not-a-uuid", consent: "maybe", sort: "salary", dir: "up", view: "grid" })).toEqual(EMPTY_POOL_FILTERS);
  });

  it("round-trips through the address", () => {
    const f = parsePoolFilters({ q: "  Maria   Santos ", status: "active_pool", sort: "name", dir: "asc", view: "cards", consent: "missing", bsn: "1", available: "yes", folder: "11111111-1111-4111-8111-111111111111" });
    expect(f.q).toBe("Maria Santos");
    expect(parsePoolFilters(poolFiltersToQuery(f))).toEqual(f);
  });

  it("leaves defaults out of the address", () => {
    expect(Object.values(poolFiltersToQuery(EMPTY_POOL_FILTERS)).filter(Boolean)).toEqual([]);
  });

  it("reads the video filter, round-trips it, and counts it as filtering", () => {
    expect(parsePoolFilters({ vr: "yes" }).vr).toBe("yes");
    expect(parsePoolFilters({ vr: "no" }).vr).toBe("no");
    expect(parsePoolFilters({ vr: "maybe" }).vr).toBeNull();
    const f = parsePoolFilters({ vr: "no", status: "pending_vr" });
    expect(parsePoolFilters(poolFiltersToQuery(f))).toEqual(f);
    expect(isFiltering(parsePoolFilters({ vr: "yes" }))).toBe(true);
  });

  it("reads the system check filter and the follow-up sort (oldest follow-up first by default)", () => {
    // Passed initial interview and system check, or not yet: the old per-result values are no longer read.
    expect(parsePoolFilters({ sc: "pass" }).sc).toBe("pass");
    expect(parsePoolFilters({ sc: "needs_upgrade" }).sc).toBeNull();
    expect(parsePoolFilters({ sc: "mac" }).sc).toBeNull();
    expect(parsePoolFilters({ sc: "none" }).sc).toBe("none");
    expect(parsePoolFilters({ sc: "great" }).sc).toBeNull();
    const f = parsePoolFilters({ sc: "none", sort: "followup" });
    expect(f.dir).toBe("asc");
    expect(parsePoolFilters(poolFiltersToQuery(f))).toEqual(f);
    expect(isFiltering(parsePoolFilters({ sc: "pass" }))).toBe(true);
  });

  it("takes the first value when a key repeats", () => {
    expect(parsePoolFilters({ status: ["hired", "withdrew"] }).status).toBe("hired");
  });
});
