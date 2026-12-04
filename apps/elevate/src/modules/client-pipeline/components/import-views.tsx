"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useAsk } from "@/components/confirm-dialog";
import { toast } from "@/components/feedback-dialog";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useRun } from "@/modules/recruiting/components/use-run";
import { DEAL_STATUSES, STATUS_LABELS, type DealStatus } from "../constants";
import { applyPipelineImport, discardPipelineImport, undoPipelineImport } from "../import/actions";
import type { SheetFlag, SheetRow } from "../import/parse";
import { formatVaHalves } from "../validators";

/** Step 1: choose the file. It is read and staged; the preview opens next. Nothing changes until Import is pressed there. */
export function PipelineSheetUploader() {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  async function upload() {
    if (!file) return;
    const form = new FormData();
    form.set("file", file);
    setBusy(true);
    try {
      const response = await fetch("/api/client-pipeline/import/stage", { method: "POST", body: form });
      const body = (await response.json().catch(() => null)) as { ok: boolean; error?: string; batchId?: string } | null;
      if (!body?.ok || !body.batchId) return void toast.error(body?.error ?? "Something went wrong. Please try again.");
      router.push(`/client-pipeline/import/${body.batchId}`);
    } catch {
      toast.error("No connection. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 rounded-xl border bg-card p-4">
      <h2 className="text-lg font-semibold">Upload the spreadsheet</h2>
      <p className="text-sm text-muted-foreground">
        Download the Google Sheet as CSV or Excel (File, Download). The first row must name the columns: Client, number of VAs, Status, Start Date, VA Hired, Notes. You see every row before anything is added.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="cpi-file">CSV or Excel file (2 MB at most)</Label>
        <Input id="cpi-file" type="file" accept=".csv,.xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </div>
      <Button onClick={upload} disabled={!file || busy}>
        {busy ? "Reading..." : "Read the file"}
      </Button>
    </div>
  );
}

type Fix = { exclude: boolean; vaCount?: string; status?: DealStatus; startDate?: string };

/** Step 2: every row as it would be imported. Flagged rows must be fixed here or left out before Import works. */
export function PipelineImportPreview({ batchId, rows }: { batchId: string; rows: (SheetRow & { existing: boolean })[] }) {
  const router = useRouter();
  const { run, pending } = useRun();
  const ask = useAsk();
  const [fixes, setFixes] = useState<Record<number, Fix>>({});
  const fixOf = (line: number): Fix => fixes[line] ?? { exclude: false };
  const setFix = (line: number, f: Partial<Fix>) => setFixes({ ...fixes, [line]: { ...fixOf(line), ...f } });
  const flagged = rows.filter((r) => r.flags.length > 0);
  const unresolved = flagged.filter((r) => {
    const f = fixOf(r.line);
    if (f.exclude) return false;
    return r.flags.some((flag) => (flag.kind === "va" ? !f.vaCount : flag.kind === "status" ? !f.status : flag.kind === "date" ? f.startDate === undefined : true));
  });

  return (
    <div className="space-y-4">
      {flagged.length > 0 ? (
        <Alert variant="warning">
          {flagged.length} {flagged.length === 1 ? "row needs" : "rows need"} a fix: type the number of VAs as a whole number or a half, pick the status, or leave the row out. Nothing was guessed.
        </Alert>
      ) : (
        <Alert variant="success">Every row can be imported.</Alert>
      )}
      <Table stack>
        <TableHeader>
          <TableRow>
            <TableHead>Row</TableHead>
            <TableHead>Client</TableHead>
            <TableHead>VAs</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Start date</TableHead>
            <TableHead>VA hired</TableHead>
            <TableHead>Leave out</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const f = fixOf(r.line);
            const flagOf = (kind: SheetFlag["kind"]) => r.flags.find((x) => x.kind === kind)?.message;
            const nameFlag = flagOf("name");
            const vaFlag = flagOf("va");
            const statusFlag = flagOf("status");
            const dateFlag = flagOf("date");
            return (
              <TableRow key={r.line} className={f.exclude ? "opacity-50" : undefined}>
                <TableCell label="Row" className="tabular-nums">
                  {r.line}
                </TableCell>
                <TableCell label="Client" className="font-medium">
                  {r.businessName || <span className="text-destructive">No name</span>}
                  {nameFlag && r.businessName ? <p className="text-xs text-warning">{nameFlag}: leave the row out or fix the sheet.</p> : null}
                  {r.existing ? <Badge variant="secondary" className="ml-2">Adds a deal to this client</Badge> : null}
                </TableCell>
                <TableCell label="VAs">
                  {vaFlag ? (
                    <div className="space-y-1">
                      <p className="text-xs text-warning">{vaFlag}</p>
                      <Label htmlFor={`va-${r.line}`} className="sr-only">
                        Number of VAs for row {r.line}
                      </Label>
                      <Input id={`va-${r.line}`} className="w-24" inputMode="decimal" value={f.vaCount ?? ""} onChange={(e) => setFix(r.line, { vaCount: e.target.value })} placeholder="1" />
                    </div>
                  ) : r.vaHalves !== null ? (
                    formatVaHalves(r.vaHalves)
                  ) : null}
                </TableCell>
                <TableCell label="Status">
                  {statusFlag ? (
                    <div className="space-y-1">
                      <p className="text-xs text-warning">{statusFlag}</p>
                      <Label htmlFor={`st-${r.line}`} className="sr-only">
                        Status for row {r.line}
                      </Label>
                      <NativeSelect id={`st-${r.line}`} value={f.status ?? ""} onChange={(e) => setFix(r.line, { status: (e.target.value || undefined) as DealStatus | undefined })}>
                        <option value="">Choose</option>
                        {DEAL_STATUSES.map((s) => (
                          <option key={s} value={s}>
                            {STATUS_LABELS[s]}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                  ) : r.status ? (
                    STATUS_LABELS[r.status]
                  ) : null}
                </TableCell>
                <TableCell label="Start date">
                  {dateFlag ? (
                    <div className="space-y-1">
                      <p className="text-xs text-warning">{dateFlag}</p>
                      <Label htmlFor={`sd-${r.line}`} className="sr-only">
                        Start date for row {r.line}
                      </Label>
                      <Input id={`sd-${r.line}`} type="date" className="w-40" value={f.startDate ?? ""} onChange={(e) => setFix(r.line, { startDate: e.target.value })} />
                    </div>
                  ) : (
                    (r.startDate ?? "-")
                  )}
                </TableCell>
                <TableCell label="VA hired">{r.vaNames || "-"}</TableCell>
                <TableCell label="Leave out">
                  <input type="checkbox" className="size-4" aria-label={`Leave out row ${r.line}`} checked={f.exclude} onChange={(e) => setFix(r.line, { exclude: e.target.checked })} />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <p className="text-xs text-muted-foreground">VA names are kept as written. Link each person from People later with Change status on the deal; nothing is matched for you.</p>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={pending || unresolved.length > 0}
          onClick={() =>
            run(
              () => applyPipelineImport({ batchId, fixes: Object.entries(fixes).map(([line, f]) => ({ line: Number(line), ...f })) }),
              (d) => (d ? `Imported ${d.dealsCreated} deals for ${d.prospectsCreated} new clients.` : "Imported."),
              () => router.push("/client-pipeline"),
            )
          }
        >
          Import {rows.length - Object.values(fixes).filter((f) => f.exclude).length} rows
        </Button>
        <Button
          variant="outline"
          disabled={pending}
          onClick={async () => {
            if (!(await ask("Discard this preview? The uploaded rows are removed; nothing was imported.", { confirmLabel: "Discard preview" }))) return;
            run(() => discardPipelineImport({ batchId }), "Preview discarded.", () => router.push("/client-pipeline/import"));
          }}
        >
          Discard
        </Button>
        {unresolved.length > 0 ? <p className="self-center text-sm text-muted-foreground">Fix or leave out {unresolved.length} more {unresolved.length === 1 ? "row" : "rows"} first.</p> : null}
      </div>
    </div>
  );
}

export function UndoImportButton({ batchId }: { batchId: string }) {
  const { run, pending } = useRun();
  const ask = useAsk();
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={async () => {
        if (!(await ask("Undo this import? Every deal it added is archived, and every client it created with no other deal. History is kept.", { confirmLabel: "Undo import" }))) return;
        run(() => undoPipelineImport({ batchId }), (d) => (d ? `Archived ${d.deals} deals and ${d.prospects} clients.` : "Import undone."));
      }}
    >
      Undo
    </Button>
  );
}
