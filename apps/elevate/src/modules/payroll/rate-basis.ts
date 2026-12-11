// How a rate is paid: a monthly rate, or (internal team) an amount per FTE. Pure: what the Update rate form starts with when a person moves
// from one to the other, for example someone who leaves the internal team and gets a fixed monthly rate.

export type PayBasis = "monthly" | "per_fte";

/** The alias suggested for a rate paid per FTE: a person who already has a rate (for example as a VA) is paid for a second role, which needs its own alias. */
export const INTERNAL_ALIAS = "Internal team";

const isInternalAlias = (alias: string) => alias.trim().toLowerCase() === INTERNAL_ALIAS.toLowerCase();

/**
 * The alias and FTE count the form offers for `next`. Unchanged: what the rate has. Leaving per FTE: the FTE count is "0", so a fixed rate does
 * not raise the total the rest of the internal team is paid on (a per-FTE rate never counted), and the suggested "Internal team" alias is
 * dropped, since the alias is printed on their statement. Going to per FTE: no count (it has none), and the alias is suggested when empty.
 */
export function basisDefaults(rate: { basis: PayBasis; alias: string | null; fte: string | null }, next: PayBasis): { alias: string; fte: string } {
  const alias = rate.alias ?? "";
  if (next === rate.basis) return { alias, fte: rate.fte ?? "" };
  if (next === "monthly") return { alias: isInternalAlias(alias) ? "" : alias, fte: "0" };
  return { alias: alias.trim() === "" ? INTERNAL_ALIAS : alias, fte: "" };
}
