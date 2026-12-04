// What the client pipeline list can be filtered and sorted by. Pure: it reads the address (?q=&status=...) and turns anything it does
// not recognise into "no filter", so a hand-typed or stale link never errors and nothing odd reaches the query.
import { DEAL_STATUSES, type DealStatus } from "./constants";

export const PIPELINE_SORTS = ["updated", "name", "follow_up", "status"] as const;
export type PipelineSort = (typeof PIPELINE_SORTS)[number];
export const PIPELINE_SORT_LABELS: Record<PipelineSort, string> = { updated: "Recently changed", name: "Client (A to Z)", follow_up: "Follow-up date, soonest first", status: "Status order" };

/** "open" = every deal not placed and not lost (the default); "all" includes closed deals. */
export type StatusFilter = DealStatus | "open" | "all";
export type PipelineView = "table" | "board";

export type PipelineFilters = { q: string; status: StatusFilter; industry: string | null; followUpOnly: boolean; sort: PipelineSort; view: PipelineView };

export const EMPTY_FILTERS: PipelineFilters = { q: "", status: "open", industry: null, followUpOnly: false, sort: "updated", view: "table" };
export const SEARCH_MAX = 100;

const first = (v: unknown): string => (Array.isArray(v) ? first(v[0]) : typeof v === "string" ? v : "");

export function parsePipelineFilters(raw: Record<string, unknown>): PipelineFilters {
  const status = first(raw.status);
  const sort = first(raw.sort);
  const industry = first(raw.industry).replace(/\s+/g, " ").trim().slice(0, 80);
  return {
    q: first(raw.q).replace(/\s+/g, " ").trim().slice(0, SEARCH_MAX),
    status: status === "all" || (DEAL_STATUSES as readonly string[]).includes(status) ? (status as StatusFilter) : "open",
    industry: industry || null,
    followUpOnly: first(raw.followup) === "1",
    sort: (PIPELINE_SORTS as readonly string[]).includes(sort) ? (sort as PipelineSort) : "updated",
    view: first(raw.view) === "board" ? "board" : "table",
  };
}

/** The same filters as an address query (only what differs from "no filter"), for the pager, the view switch and the Reset link. */
export function filtersToQuery(f: PipelineFilters): Record<string, string | undefined> {
  return {
    q: f.q || undefined,
    status: f.status === "open" ? undefined : f.status,
    industry: f.industry ?? undefined,
    followup: f.followUpOnly ? "1" : undefined,
    sort: f.sort === "updated" ? undefined : f.sort,
    view: f.view === "table" ? undefined : f.view,
  };
}

/** `%` and `_` typed into the search box are matched as themselves. */
export const likePattern = (q: string) => `%${q.replace(/[\%_]/g, (c) => `\${c}`)}%`;
