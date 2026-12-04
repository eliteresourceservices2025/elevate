import type { DealStatus } from "../constants";
import { isoDate, vaCount } from "../validators";

// Reads the executives' client spreadsheet (columns: Client, number of VAs, Status, Start Date, VA Hired, Notes). Pure, so it is tested
// without a database. Nothing is guessed: a VA count that is not a whole number or a half ("3-2", "6-100"), an unknown status or an
// unreadable date flags the row, and the preview asks for a fix or to leave the row out. VA names are kept as text, never matched to People.

/** What a flag is about, so the preview puts its fix in the right column (never judged from the wording, which holds the cell's text). */
export type SheetFlag = { kind: "name" | "va" | "status" | "date"; message: string };

export type SheetRow = {
  line: number;
  businessName: string;
  vaRaw: string;
  vaHalves: number | null;
  statusRaw: string;
  status: DealStatus | null;
  startRaw: string;
  startDate: string | null;
  vaNames: string;
  notes: string;
  flags: SheetFlag[];
};

export type ParsedSheet = { rows: SheetRow[] } | { error: string };

const HEADERS = {
  client: ["client", "client name", "client business name", "business name"],
  vas: ["number of vas", "no of vas", "no. of vas", "vas", "va count", "how many va needed", "how many vas needed"],
  status: ["status"],
  start: ["start date", "start"],
  hired: ["va hired", "vas hired", "va placed", "name of va"],
  notes: ["notes", "note"],
} as const;

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** The sheet's statuses (and the pipeline's own labels, so a re-export reads too). */
const STATUS_MAP: Record<string, DealStatus> = {
  "va hired": "placed",
  placed: "placed",
  hired: "placed",
  "no longer interested": "no_longer_interested",
  "no longer intrested": "no_longer_interested",
  "not interested": "no_longer_interested",
  "waiting on contract": "waiting_for_contract",
  "waiting for contract": "waiting_for_contract",
  interviewing: "interviewing",
  "initial meeting": "initial_meeting",
  "contract sent": "contract_sent",
  "contract signed": "contract_signed",
};

export const mapSheetStatus = (raw: string): DealStatus | null => STATUS_MAP[norm(raw).replace(/[.…]+$/, "")] ?? null;

/** "09/16/2026", "9/16/26", "2026-09-16" -> "2026-09-16"; anything else null. */
export function parseSheetDate(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  let ymd: string | null = null;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(t);
  if (us) {
    const year = us[3].length === 2 ? `20${us[3]}` : us[3];
    ymd = `${year}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(t)) {
    ymd = t;
  }
  return ymd && isoDate.safeParse(ymd).success ? ymd : null;
}

export function parseVaCount(raw: string): number | null {
  const r = vaCount.safeParse(raw);
  return r.success ? r.data : null;
}

/** Which column is which, from the header row. Null when the client or status column is missing. */
export function findColumns(header: string[]): Record<keyof typeof HEADERS, number> | null {
  const h = header.map(norm);
  const at = (names: readonly string[]) => h.findIndex((x) => names.includes(x));
  const cols = { client: at(HEADERS.client), vas: at(HEADERS.vas), status: at(HEADERS.status), start: at(HEADERS.start), hired: at(HEADERS.hired), notes: at(HEADERS.notes) };
  return cols.client < 0 || cols.status < 0 ? null : cols;
}

export function checkRow(row: Omit<SheetRow, "flags" | "vaHalves" | "status" | "startDate">): SheetRow {
  const flags: SheetFlag[] = [];
  if (!row.businessName) flags.push({ kind: "name", message: "No client name" });
  if (row.businessName.length > 120) flags.push({ kind: "name", message: "Client name longer than 120 characters" });
  const vaHalves = parseVaCount(row.vaRaw);
  if (vaHalves === null) flags.push({ kind: "va", message: row.vaRaw ? `"${row.vaRaw}" is not a number of VAs: enter a whole number or a half` : "No number of VAs" });
  const status = mapSheetStatus(row.statusRaw);
  if (!status) flags.push({ kind: "status", message: row.statusRaw ? `Unknown status "${row.statusRaw}"` : "No status" });
  const startDate = parseSheetDate(row.startRaw);
  if (row.startRaw.trim() && !startDate) flags.push({ kind: "date", message: `"${row.startRaw}" is not a date` });
  return { ...row, vaHalves, status, startDate, flags };
}

export function parseSheet(records: string[][]): ParsedSheet {
  const header = records[0] ?? [];
  const cols = findColumns(header);
  if (!cols) return { error: "The first row must name the columns, with at least Client and Status (as in the spreadsheet: Client, number of VAs, Status, Start Date, VA Hired, Notes)." };
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "").replace(/\s+/g, " ").trim() : "");
  const rows: SheetRow[] = [];
  records.slice(1).forEach((r, i) => {
    if (r.every((c) => !c || !c.trim())) return;
    rows.push(
      checkRow({
        line: i + 2,
        businessName: cell(r, cols.client),
        vaRaw: cell(r, cols.vas),
        statusRaw: cell(r, cols.status),
        startRaw: cell(r, cols.start),
        vaNames: cell(r, cols.hired).slice(0, 500),
        notes: (cols.notes >= 0 ? (r[cols.notes] ?? "").trim() : "").slice(0, 2000),
      }),
    );
  });
  if (rows.length === 0) return { error: "No rows were found under the header." };
  if (rows.length > 500) return { error: "The sheet has more than 500 rows." };
  return { rows };
}

/** A short role title from the sheet's notes ("Part Time Translator"), else a plain default the executives can rename. */
export function roleTitleFrom(notes: string): string {
  const first = notes.split(/\r?\n/)[0]?.trim() ?? "";
  return first && first.length <= 80 ? first : "VA request";
}
