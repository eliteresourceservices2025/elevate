"use client";

import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, Download } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { FormDialog, useFormDialog } from "@/components/form-dialog";
import { Alert } from "@/components/ui/alert";
import { Badge, badgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { HintedLabel } from "@/components/field-hint";
import { PAYROLL_HINTS } from "../hints";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useRun } from "@/modules/recruiting/components/use-run";
import { exportRemitlyList, markPaid, setPaymentStatus } from "../actions";
import { BANK_STATUS_LABELS, PAYMENT_GROUP_LABELS, PAYMENT_LABELS as P } from "../constants";
import { BANK_STATUS_VARIANT, countPayments, PAYMENT_GROUPS, type BankStatus, type PaymentGroup } from "../payment-status";
import { DEFAULT_PAYMENT_SORT, nextSort, PAYMENT_SORT_CHOICES, sortPayments, type PaymentSort, type PaymentSortKey } from "../payment-sort";
import { DEFAULT_PAYMENT_ZONE, inOtherZone, isPaymentZone, quickDates, whenLabel, ZONE_CHOICES, ZONE_LABELS, type PaymentZone } from "../payment-when";
import type { PaymentsView } from "../queries";

type Now = { date: string; time: string };

/** Today, tomorrow and next Tuesday beside a date box: one tap instead of the calendar. */
function QuickDates({ from, onPick }: { from: string; onPick: (value: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {quickDates(from).map((q) => (
        <Button key={q.label} type="button" size="sm" variant="outline" onClick={() => onPick(q.value)}>
          {q.label}
        </Button>
      ))}
    </div>
  );
}

/** Cents as typed in the box ("351.66"), for a payment that is being corrected. */
const typedUsd = (cents: string | null): string => (cents === null || BigInt(cents) < 0n ? "" : `${BigInt(cents) / 100n}.${(BigInt(cents) % 100n).toString().padStart(2, "0")}`);

/** A column title that sorts the table: it names the direction for assistive tools, and shows it with an arrow. */
function SortTitle({ label, sortKey, sort, onSort }: { label: string; sortKey: PaymentSortKey; sort: PaymentSort; onSort: (key: PaymentSortKey) => void }) {
  const active = sort.key === sortKey;
  const Arrow = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <button type="button" onClick={() => onSort(sortKey)} className="inline-flex items-center gap-1 rounded-sm font-semibold outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
      {label}
      <Arrow className={active ? "size-3.5" : "size-3.5 text-muted-foreground"} aria-hidden />
    </button>
  );
}

// Paying an approved run: the Remitly list, and one reference per person. The server decides everything (approval, who is on the run);
// this panel only offers what makes sense.

function MarkPaidForm({
  runId,
  employeeId,
  current,
  currentUsd,
  usdUnreadable,
  currentSent,
  currentExpected,
  now,
}: {
  runId: string;
  employeeId: string;
  current: string;
  /** The dollars recorded with the payment being corrected, as typed ("351.66"); blank when none. */
  currentUsd: string;
  /** The dollars saved with this payment can't be read: saving would replace them. */
  usdUnreadable: boolean;
  /** The dates of the payment being corrected, or null for a new one (the form then starts at the time now in Manila). */
  currentSent: { date: string; time: string | null } | null;
  currentExpected: { date: string; time: string | null; zone: PaymentZone | null } | null;
  now: Now;
}) {
  const { run, pending } = useRun();
  const dialog = useFormDialog();
  const [reference, setReference] = useState(current);
  const [paidOn, setPaidOn] = useState(currentSent?.date ?? now.date);
  const [sentTime, setSentTime] = useState(currentSent ? (currentSent.time ?? "") : now.time);
  const [expectedOn, setExpectedOn] = useState(currentExpected?.date ?? "");
  const [expectedTime, setExpectedTime] = useState(currentExpected?.time ?? "");
  const [expectedZone, setExpectedZone] = useState<PaymentZone>(currentExpected?.zone ?? DEFAULT_PAYMENT_ZONE);
  // The same moment on the other zone's clock, shown while a time is typed so nobody has to work it out.
  const elsewhere = expectedOn && expectedTime ? inOtherZone(expectedOn, expectedTime, expectedZone) : null;
  const [usd, setUsd] = useState(currentUsd);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => markPaid({ runId, employeeId, reference, paidOn, sentTime, expectedOn, expectedTime, expectedZone, amountUsd: usd }),
          P.marked,
          () => dialog?.close(true),
        );
      }}
    >
      <div className="space-y-1">
        <HintedLabel htmlFor={`ref-${employeeId}`} hint={PAYROLL_HINTS.paymentReference}>{P.reference}</HintedLabel>
        <Input
          id={`ref-${employeeId}`}
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          maxLength={100}
          required
          autoComplete="off"
        />
      </div>
      <div className="space-y-1">
        <HintedLabel htmlFor={`paid-${employeeId}`} hint={PAYROLL_HINTS.paymentPaidOn}>{P.paidOn}</HintedLabel>
        <div className="flex flex-wrap items-center gap-2">
          <Input id={`paid-${employeeId}`} type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} required className="w-auto" />
          <Input id={`sent-time-${employeeId}`} type="time" aria-label={P.sentTime} title={PAYROLL_HINTS.paymentSentTime} value={sentTime} onChange={(e) => setSentTime(e.target.value)} className="w-auto" />
          <span className="text-xs text-muted-foreground">{ZONE_LABELS[DEFAULT_PAYMENT_ZONE]}</span>
        </div>
        <QuickDates from={now.date} onPick={setPaidOn} />
      </div>
      <div className="space-y-1">
        <HintedLabel htmlFor={`expected-${employeeId}`} hint={PAYROLL_HINTS.paymentExpected}>{P.expectedOn}</HintedLabel>
        <div className="flex flex-wrap items-center gap-2">
          <Input id={`expected-${employeeId}`} type="date" value={expectedOn} min={paidOn} onChange={(e) => setExpectedOn(e.target.value)} className="w-auto" />
          <Input id={`expected-time-${employeeId}`} type="time" aria-label={P.expectedTime} value={expectedTime} onChange={(e) => setExpectedTime(e.target.value)} disabled={!expectedOn} className="w-auto" />
          <NativeSelect
            aria-label={P.expectedZone}
            value={expectedZone}
            onChange={(e) => {
              if (isPaymentZone(e.target.value)) setExpectedZone(e.target.value);
            }}
            disabled={!expectedOn}
            className="w-auto"
          >
            {ZONE_CHOICES.map((z) => (
              <option key={z.value} value={z.value}>
                {z.label}
              </option>
            ))}
          </NativeSelect>
          {expectedOn ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => { setExpectedOn(""); setExpectedTime(""); }}>
              Clear
            </Button>
          ) : null}
        </div>
        {elsewhere ? <p className="text-xs text-muted-foreground">{`That is ${elsewhere}`}</p> : null}
        <QuickDates from={paidOn || now.date} onPick={setExpectedOn} />
      </div>
      <div className="space-y-1">
        <HintedLabel htmlFor={`usd-${employeeId}`} hint={PAYROLL_HINTS.paymentUsd}>{P.amountUsd}</HintedLabel>
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground" aria-hidden>
            $
          </span>
          <Input id={`usd-${employeeId}`} inputMode="decimal" value={usd} onChange={(e) => setUsd(e.target.value)} placeholder="351.66" autoComplete="off" />
        </div>
        {usdUnreadable ? <p className="text-xs text-warning">{P.usdUnreadableWarning}</p> : null}
      </div>
      <Button type="submit" disabled={pending}>
        {P.markPaid}
      </Button>
    </form>
  );
}

const DOT: Record<BankStatus, string> = { cleared: "bg-success", pending: "bg-warning", failed: "bg-destructive" };

/** The coloured word for where a payment stands at the bank; the dot repeats the colour, the word carries the meaning. */
function BankStatusText({ status, usd }: { status: BankStatus; usd: string | null }) {
  return (
    <>
      <span className={cn("size-1.5 rounded-full", DOT[status])} aria-hidden />
      {BANK_STATUS_LABELS[status]}
      {usd ? <span className="ml-1 tabular-nums">{usd}</span> : null}
    </>
  );
}

/** Asks what happened when a payment failed (optional) and saves the failure. */
function FailedForm({ runId, employeeId, paymentId }: { runId: string; employeeId: string; paymentId: string }) {
  const { run, pending } = useRun();
  const dialog = useFormDialog();
  const [reason, setReason] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => setPaymentStatus({ runId, employeeId, paymentId, status: "failed", reason }), P.statusSaved, () => dialog?.close(true));
      }}
    >
      <div className="space-y-1">
        <Label htmlFor={`failed-${employeeId}`}>{P.failedReason}</Label>
        <Textarea id={`failed-${employeeId}`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} rows={3} />
        <p className="text-xs text-muted-foreground">{P.failedReasonHint}</p>
      </div>
      <Button type="submit" variant="destructive" disabled={pending}>
        {P.markFailed}
      </Button>
    </form>
  );
}

type Person = PaymentsView["people"][number];

/**
 * The Paid (USD) cell: the dollars inside a pill coloured by the bank status. People who can mark paid open it as a menu to change the
 * status (Failed asks for an optional reason); the reason shows under the pill.
 */
function BankStatusCell({ runId, person, canChange }: { runId: string; person: Person; canChange: boolean }) {
  const { run, pending } = useRun();
  const [failedOpen, setFailedOpen] = useState(false);
  // The Failed window opens from a menu item, so on close focus goes back to the pill (keyboard users stay on the row).
  const pillRef = useRef<HTMLButtonElement>(null);
  const onFailedOpenChange = (next: boolean) => {
    setFailedOpen(next);
    if (!next) requestAnimationFrame(() => pillRef.current?.focus());
  };
  const payment = person.payment;
  if (!payment) return <>{P.none}</>;
  const status = payment.bankStatus;
  const set = (next: BankStatus) => run(() => setPaymentStatus({ runId, employeeId: person.employeeId, paymentId: payment.id, status: next }), P.statusSaved);
  return (
    <div className="space-y-1">
      {canChange ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            ref={pillRef}
            disabled={pending}
            aria-label={P.changeBankStatus(person.name, BANK_STATUS_LABELS[status])}
            className={cn(badgeVariants({ variant: BANK_STATUS_VARIANT[status] }), "h-6 cursor-pointer gap-1.5 px-2.5 outline-none hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring")}
          >
            <BankStatusText status={status} usd={payment.usd} />
            <ChevronDown className="size-3" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {(["pending", "cleared"] as const).map((s) => (
              <DropdownMenuItem key={s} disabled={s === status} onClick={() => set(s)}>
                <span className={cn("size-2 rounded-full", DOT[s])} aria-hidden />
                {BANK_STATUS_LABELS[s]}
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem onClick={() => setFailedOpen(true)}>
              <span className={cn("size-2 rounded-full", DOT.failed)} aria-hidden />
              {`${BANK_STATUS_LABELS.failed}…`}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Badge variant={BANK_STATUS_VARIANT[status]} className="gap-1.5">
          <BankStatusText status={status} usd={payment.usd} />
        </Badge>
      )}
      {status === "failed" && payment.failedReason ? <p className="max-w-56 text-xs text-destructive">{P.failedNote(payment.failedReason)}</p> : null}
      {canChange ? (
        <FormDialog label={P.markFailed} title={P.failedTitle(person.name)} open={failedOpen} onOpenChange={onFailedOpenChange} hideTrigger>
          <FailedForm runId={runId} employeeId={person.employeeId} paymentId={payment.id} />
        </FormDialog>
      ) : null}
    </div>
  );
}

function PaymentTable({ view, people, sort, setSort, now }: { view: PaymentsView; people: Person[]; sort: PaymentSort; setSort: (s: PaymentSort) => void; now: Now }) {
  // The dollars column is for the people who can read what was recorded (the same people who read the references).
  const showUsd = view.canMarkPaid;
  const ariaSort = (key: PaymentSortKey) => (sort.key === key ? (sort.dir === "asc" ? "ascending" : "descending") : "none");
  return (
    <Table stack stickyHeader>
      <TableHeader>
        <TableRow>
          <TableHead aria-sort={ariaSort("name")} className="w-[20%]">
            <SortTitle label={P.person} sortKey="name" sort={sort} onSort={(k) => setSort(nextSort(sort, k))} />
          </TableHead>
          <TableHead aria-sort={ariaSort("client")} className="w-[20%]">
            <SortTitle label={P.client} sortKey="client" sort={sort} onSort={(k) => setSort(nextSort(sort, k))} />
          </TableHead>
          <TableHead aria-sort={ariaSort("status")} className="w-[20%]">
            <SortTitle label={P.status} sortKey="status" sort={sort} onSort={(k) => setSort(nextSort(sort, k))} />
          </TableHead>
          <TableHead className="w-[14%]">{P.reference}</TableHead>
          {showUsd ? (
            <TableHead aria-sort={ariaSort("usd")} className="w-[15%]">
              <SortTitle label={P.usd} sortKey="usd" sort={sort} onSort={(k) => setSort(nextSort(sort, k))} />
            </TableHead>
          ) : null}
          <TableHead>
            <span className="sr-only">{P.actions}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {people.map((p) => {
          const failed = p.payment?.bankStatus === "failed";
          return (
            <TableRow key={p.employeeId}>
              <TableCell label={P.person} className="font-medium">
                {p.name}
              </TableCell>
              <TableCell label={P.client}>{p.clients || P.none}</TableCell>
              <TableCell label={P.status}>
                {p.payment ? (
                  <div className="space-y-1">
                    <Badge variant={BANK_STATUS_VARIANT[p.payment.bankStatus]}>{`${P.paid} ${whenLabel(p.payment.paidOn, p.payment.sentTime)}`}</Badge>
                    {/* Viewers have no dollars column, so the bank status is spelled out here for them. */}
                    {!showUsd ? <p className="text-xs text-muted-foreground">{BANK_STATUS_LABELS[p.payment.bankStatus]}</p> : null}
                    {p.payment.expectedOn ? <p className="text-xs text-muted-foreground">{P.expected(whenLabel(p.payment.expectedOn, p.payment.expectedTime, p.payment.expectedZone ?? DEFAULT_PAYMENT_ZONE))}</p> : null}
                  </div>
                ) : (
                  <Badge variant="outline">{P.notPaid}</Badge>
                )}
              </TableCell>
              <TableCell label={P.reference} className="font-mono text-xs">
                {p.payment
                  ? (p.payment.reference ?? (
                      <span className="font-sans text-muted-foreground">
                        {P.markedBy(p.payment.markedBy)}
                      </span>
                    ))
                  : P.none}
              </TableCell>
              {showUsd ? (
                <TableCell label={P.usd}>
                  <BankStatusCell runId={view.runId} person={p} canChange={view.canMarkPaid} />
                </TableCell>
              ) : null}
              <TableCell label={P.actions}>
                {view.canMarkPaid ? (
                  <FormDialog
                    label={!p.payment ? P.markPaid : failed ? P.payAgain : P.correct}
                    title={!p.payment ? P.markPaidTitle(p.name) : failed ? P.payAgainTitle(p.name) : P.correctTitle(p.name)}
                    variant="outline"
                  >
                    {/* Paying again is a new transfer: the form starts empty, like a first payment. */}
                    <MarkPaidForm
                      runId={view.runId}
                      employeeId={p.employeeId}
                      current={failed ? "" : (p.payment?.reference ?? "")}
                      currentUsd={failed ? "" : typedUsd(p.payment?.usdCents ?? null)}
                      usdUnreadable={!failed && p.payment?.usd === P.usdUnreadable}
                      currentSent={p.payment && !failed ? { date: p.payment.paidOn, time: p.payment.sentTime } : null}
                      currentExpected={p.payment?.expectedOn && !failed ? { date: p.payment.expectedOn, time: p.payment.expectedTime, zone: p.payment.expectedZone } : null}
                      now={now}
                    />
                  </FormDialog>
                ) : null}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** "40 of 43 paid · 36 cleared · 3 pending · 1 failed" */
const summary = (people: readonly Person[]): string => {
  const c = countPayments(people);
  const states = P.counts(c);
  return states ? `${P.progress(c.paid, c.people)} · ${states}` : P.progress(c.paid, c.people);
};

export function PaymentsPanel({ view, now }: { view: PaymentsView; now: Now }) {
  const { run, pending } = useRun();
  const [sort, setSort] = useState<PaymentSort>(DEFAULT_PAYMENT_SORT);
  const people = useMemo(() => sortPayments(view.people, sort), [view.people, sort]);
  const showUsd = view.canMarkPaid;
  const someUnreadable = showUsd && view.people.some((p) => p.payment?.usd === P.usdUnreadable);
  const failed = countPayments(view.people).failed;
  // The internal team paid per FTE is listed and downloaded on its own (owner decision 2026-12-03); without anyone paid per FTE the
  // panel is one table, as before.
  const split = view.people.some((p) => p.group === "internal");
  const sections: { group: PaymentGroup | null; rows: Person[] }[] = split
    ? PAYMENT_GROUPS.map((g) => ({ group: g, rows: people.filter((p) => p.group === g) })).filter((s) => s.rows.length > 0)
    : [{ group: null, rows: people }];

  const download = (group: PaymentGroup | null) =>
    run<{ fileName: string; csv: string; rows: number; missingDetails: number; test: boolean }>(
      async () => {
        const result = await exportRemitlyList(group ? { runId: view.runId, group } : { runId: view.runId });
        if (result.ok) {
          const url = URL.createObjectURL(
            new Blob([result.data.csv], { type: "text/csv;charset=utf-8" }),
          );
          const a = document.createElement("a");
          a.href = url;
          a.download = result.data.fileName;
          a.click();
          URL.revokeObjectURL(url);
        }
        return result;
      },
      (d) => `${P.downloaded(d?.rows ?? 0)}${d && d.missingDetails > 0 ? ` ${P.missingDetails(d.missingDetails)}` : ""}`,
    );
  const downloadButton = (group: PaymentGroup | null) =>
    view.canExport ? (
      <Button type="button" variant="outline" disabled={pending} onClick={() => download(group)}>
        <Download className="size-4" aria-hidden />
        {group ? P.downloadGroup(group) : P.download}
      </Button>
    ) : null;

  return (
    <section aria-label={P.title} className="space-y-3 rounded-2xl border bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{P.title}</h2>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-muted-foreground">
            {summary(view.people)}
            {view.usdTotal ? ` · ${P.usdTotal(view.usdTotal)}` : ""}
            {someUnreadable ? ` · ${P.usdSomeUnreadable}` : ""}
          </span>
          {split ? null : downloadButton(null)}
        </div>
      </div>
      <p className="text-sm text-muted-foreground">{P.hint}</p>
      {view.canMarkPaid ? <p className="text-sm text-muted-foreground">{P.bankStatusHint}</p> : null}
      {view.isTest ? (
        <Alert variant="warning" className="rounded-lg p-3 text-sm">
          {P.testBanner}
        </Alert>
      ) : null}
      {failed > 0 ? (
        <Alert variant="destructive" className="rounded-lg p-3 text-sm">
          {P.someFailed(failed)}
        </Alert>
      ) : view.status === "paid" ? (
        <Alert variant="success" className="rounded-lg p-3 text-sm">
          {P.allPaid}
        </Alert>
      ) : null}
      <div className="flex items-center gap-2 md:hidden">
        <Label htmlFor="payment-sort" className="text-sm">
          {P.sortBy}
        </Label>
        <NativeSelect
          id="payment-sort"
          className="w-auto"
          value={`${sort.key}:${sort.dir}`}
          onChange={(e) => setSort(PAYMENT_SORT_CHOICES.find((c) => c.value === e.target.value)?.sort ?? DEFAULT_PAYMENT_SORT)}
        >
          {PAYMENT_SORT_CHOICES.filter((c) => showUsd || c.sort.key !== "usd").map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </NativeSelect>
      </div>
      {sections.map((s) =>
        s.group ? (
          <section key={s.group} aria-labelledby={`payments-${s.group}`} className="space-y-2 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 id={`payments-${s.group}`} className="text-base font-semibold">
                  {PAYMENT_GROUP_LABELS[s.group]}
                </h3>
                <p className="text-sm text-muted-foreground">{summary(s.rows)}</p>
              </div>
              {downloadButton(s.group)}
            </div>
            <PaymentTable view={view} people={s.rows} sort={sort} setSort={setSort} now={now} />
          </section>
        ) : (
          <PaymentTable key="all" view={view} people={s.rows} sort={sort} setSort={setSort} now={now} />
        ),
      )}
    </section>
  );
}
