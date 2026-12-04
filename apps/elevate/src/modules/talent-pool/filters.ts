// What the applicant pool list can be filtered and sorted by. Pure: it reads the address and turns anything it does not recognise into
// "no filter", so a hand-typed or stale link never errors and nothing odd reaches the query.
import { isPoolSource, isPoolStatus, type PoolSource, type PoolStatus } from "./constants";

export const POOL_SORTS = ["added", "updated", "name", "status", "followup"] as const;
export type PoolSort = (typeof POOL_SORTS)[number];
export const POOL_SORT_LABELS: Record<PoolSort, string> = { added: "Date added", updated: "Last changed", name: "Name", status: "Status", followup: "Last follow-up" };
/** Names read A to Z first; dates newest first; follow-ups oldest first (who to chase next, nobody followed up yet at the top). */
export const DEFAULT_DIR: Record<PoolSort, "asc" | "desc"> = { added: "desc", updated: "desc", name: "asc", status: "asc", followup: "asc" };

export type PoolFilters = {
  q: string;
  status: PoolStatus | null;
  source: PoolSource | null;
  folderId: string | null;
  consent: "valid" | "missing" | null;
  bsnRn: boolean;
  available: "yes" | "no" | "unknown" | null;
  /** Has an active video resume, or not. */
  vr: "yes" | "no" | null;
  /** The latest system check result, or none yet. */
  sc: "pass" | "needs_upgrade" | "mac" | "none" | null;
  /** Show the archived people instead of the live ones. */
  archived: boolean;
  sort: PoolSort;
  dir: "asc" | "desc";
  view: "table" | "cards";
};

export const EMPTY_POOL_FILTERS: PoolFilters = { q: "", status: null, source: null, folderId: null, consent: null, bsnRn: false, available: null, vr: null, sc: null, archived: false, sort: "added", dir: "desc", view: "table" };

export const SEARCH_MAX = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const first = (v: unknown): string => (Array.isArray(v) ? first(v[0]) : typeof v === "string" ? v : "");

export function parsePoolFilters(raw: Record<string, unknown>): PoolFilters {
  const status = first(raw.status);
  const source = first(raw.source);
  const folder = first(raw.folder);
  const consent = first(raw.consent);
  const available = first(raw.available);
  const vr = first(raw.vr);
  const sc = first(raw.sc);
  const sortRaw = first(raw.sort);
  const sort = (POOL_SORTS as readonly string[]).includes(sortRaw) ? (sortRaw as PoolSort) : "added";
  const dir = first(raw.dir);
  return {
    q: first(raw.q).replace(/\s+/g, " ").trim().slice(0, SEARCH_MAX),
    status: isPoolStatus(status) ? status : null,
    source: isPoolSource(source) ? source : null,
    folderId: UUID.test(folder) ? folder.toLowerCase() : null,
    consent: consent === "valid" || consent === "missing" ? consent : null,
    bsnRn: first(raw.bsn) === "1",
    available: available === "yes" || available === "no" || available === "unknown" ? available : null,
    vr: vr === "yes" || vr === "no" ? vr : null,
    sc: sc === "pass" || sc === "needs_upgrade" || sc === "mac" || sc === "none" ? sc : null,
    archived: first(raw.archived) === "1",
    sort,
    dir: dir === "asc" || dir === "desc" ? dir : DEFAULT_DIR[sort],
    view: first(raw.view) === "cards" ? "cards" : "table",
  };
}

/** The same filters as an address query (only what differs from "no filter"), for the pager, sort links and Reset. */
export function poolFiltersToQuery(f: PoolFilters): Record<string, string | undefined> {
  return {
    q: f.q || undefined,
    status: f.status ?? undefined,
    source: f.source ?? undefined,
    folder: f.folderId ?? undefined,
    consent: f.consent ?? undefined,
    bsn: f.bsnRn ? "1" : undefined,
    available: f.available ?? undefined,
    vr: f.vr ?? undefined,
    sc: f.sc ?? undefined,
    archived: f.archived ? "1" : undefined,
    sort: f.sort === "added" ? undefined : f.sort,
    dir: f.dir === DEFAULT_DIR[f.sort] ? undefined : f.dir,
    view: f.view === "table" ? undefined : f.view,
  };
}

/** True when anything narrows the list (the view and the sort do not). */
export function isFiltering(f: PoolFilters): boolean {
  return Boolean(f.q || f.status || f.source || f.folderId || f.consent || f.bsnRn || f.available || f.vr || f.sc || f.archived);
}
