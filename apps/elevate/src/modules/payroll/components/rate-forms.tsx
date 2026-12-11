"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FieldHint, HintedLabel } from "@/components/field-hint";
import { useFormDialog } from "@/components/form-dialog";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useRun } from "@/modules/recruiting/components/use-run";
import { createPayLine, endPayLine, listRemovedRates, removeStoppedRates, restoreTidiedRates, tidyDoubledRates, updatePayLine, withdrawPayLine } from "../actions";
import { PAYMENT_METHODS, PAYMENT_METHOD_LABELS, type PaymentMethod } from "../constants";
import type { RemovedRateView } from "../doubled-service";
import { PAYROLL_HINTS } from "../hints";
import { sameJob } from "../lines";
import { basisDefaults, INTERNAL_ALIAS, type PayBasis } from "../rate-basis";
import { DETAIL_REASONS, reasonText, startChoicesFor, STOP_REASONS, UPDATE_REASONS, type CutoffChoice } from "../rate-start";
import type { RateOptions, RateRow } from "../queries";
import { CutoffPicker } from "./cutoff-picker";

type Fields = {
  clientId: string;
  alias: string;
  hoursPerDay: string;
  paymentMethod: PaymentMethod;
  effectiveFrom: string;
  monthly: string;
  /** How the person is paid: a monthly rate, or (internal team) an amount per FTE per cutoff. */
  basis: "monthly" | "per_fte";
  perFte: string;
  /** The default FTE count as typed ("1", "0.5", "0"); blank = not set. Not used for a per-FTE rate. */
  fte: string;
  /** This person's own overtime percents as typed; blank = the company standard. */
  otRegular: string;
  otRestDay: string;
  otRestDayOver8: string;
};

const OT_FIELDS = [
  { field: "otRegular", label: "Regular day (%)", hint: "lineOtRegular" },
  { field: "otRestDay", label: "Rest day (%)", hint: "lineOtRestDay" },
  { field: "otRestDayOver8", label: "Rest day, past 8 hours (%)", hint: "lineOtRestDayOver8" },
] as const;

const toInput = (v: Fields) => ({
  clientId: v.clientId,
  alias: v.alias,
  hoursPerDay: Number(v.hoursPerDay),
  paymentMethod: v.paymentMethod,
  effectiveFrom: v.effectiveFrom,
  basis: v.basis,
  monthly: v.basis === "monthly" ? v.monthly : "",
  perFte: v.basis === "per_fte" ? v.perFte : "",
  fte: v.basis === "monthly" ? v.fte : "",
  otRegular: v.otRegular,
  otRestDay: v.otRestDay,
  otRestDayOver8: v.otRestDayOver8,
});

const fieldsOf = (row: RateRow, effectiveFrom: string, monthly = row.monthly): Fields => ({
  clientId: row.clientId ?? "",
  alias: row.alias ?? "",
  hoursPerDay: String(row.hoursPerDay),
  paymentMethod: row.paymentMethod,
  effectiveFrom,
  basis: row.basis,
  // The typed amount is the monthly rate, or the amount per FTE for an internal-team rate.
  monthly: row.basis === "monthly" ? monthly : "",
  perFte: row.basis === "per_fte" ? monthly : "",
  fte: row.fte ?? "",
  otRegular: row.otPercent.regular,
  otRestDay: row.otPercent.restDay,
  otRestDayOver8: row.otPercent.restDayOver8,
});

const amount = (text: string) => Number.parseFloat(text.replace(/,/g, ""));

/** A rate's amount in words: "31,415.92 a month", or for the internal team "1,500.00 per FTE per cutoff". */
const rateText = (row: Pick<RateRow, "monthly" | "basis">) => (row.basis === "per_fte" ? `${row.monthly} per FTE per cutoff` : `${row.monthly} a month`);

const FTE_CHOICES = ["1", "0.5", "0"] as const;

/** The default FTE count of a contractor on a client: Not set, 1, 0.5 or 0 (a value saved earlier that is none of these stays choosable). */
function FteSelect({ id, value, onChange }: { id: string; value: string; onChange: (next: string) => void }) {
  return (
    <div className="space-y-1">
      <HintedLabel htmlFor={id} hint={PAYROLL_HINTS.lineFte}>FTE</HintedLabel>
      <NativeSelect id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Not set</option>
        {FTE_CHOICES.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
        {value !== "" && !(FTE_CHOICES as readonly string[]).includes(value) ? <option value={value}>{value}</option> : null}
      </NativeSelect>
    </div>
  );
}

/** Hours, alias, payment method and the person's own overtime percents: the rarely changed details, shown on request. */
function DetailFields({ value, onChange, idPrefix, withClient, showFte = true, showAlias = true }: { value: Fields; onChange: (next: Fields) => void; idPrefix: string; withClient?: RateOptions["clients"] | null; showFte?: boolean; showAlias?: boolean }) {
  const set = <K extends keyof Fields>(key: K, v: Fields[K]) => onChange({ ...value, [key]: v });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {withClient ? (
        <div className="space-y-1">
          <HintedLabel htmlFor={`${idPrefix}-client`} hint={PAYROLL_HINTS.lineClient}>Client (optional)</HintedLabel>
          <NativeSelect id={`${idPrefix}-client`} value={value.clientId} onChange={(e) => set("clientId", e.target.value)}>
            <option value="">No client</option>
            {withClient.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </NativeSelect>
        </div>
      ) : null}
      {showFte && value.basis === "monthly" ? <FteSelect id={`${idPrefix}-fte`} value={value.fte} onChange={(v) => set("fte", v)} /> : null}
      {showAlias ? (
        <div className="space-y-1">
          <HintedLabel htmlFor={`${idPrefix}-alias`} hint={PAYROLL_HINTS.lineAlias}>Alias (optional)</HintedLabel>
          <Input id={`${idPrefix}-alias`} value={value.alias} onChange={(e) => set("alias", e.target.value)} maxLength={80} />
        </div>
      ) : null}
      <div className="space-y-1">
        <HintedLabel htmlFor={`${idPrefix}-hours`} hint={PAYROLL_HINTS.lineHours}>Hours per day</HintedLabel>
        <Input id={`${idPrefix}-hours`} type="number" inputMode="decimal" min={1} max={12} step={0.25} value={value.hoursPerDay} onChange={(e) => set("hoursPerDay", e.target.value)} required />
      </div>
      <div className="space-y-1">
        <HintedLabel htmlFor={`${idPrefix}-method`} hint={PAYROLL_HINTS.lineMethod}>Payment method</HintedLabel>
        <NativeSelect id={`${idPrefix}-method`} value={value.paymentMethod} onChange={(e) => set("paymentMethod", e.target.value as PaymentMethod)}>
          {PAYMENT_METHODS.map((m) => (
            <option key={m} value={m}>
              {PAYMENT_METHOD_LABELS[m]}
            </option>
          ))}
        </NativeSelect>
      </div>
      <fieldset className="grid gap-3 sm:col-span-2 sm:grid-cols-3">
        <legend className="mb-1 flex items-center gap-1 text-sm font-medium">
          Overtime (OT) for this person (optional)
          <FieldHint label="Overtime for this person">{PAYROLL_HINTS.lineOt}</FieldHint>
        </legend>
        {OT_FIELDS.map((f) => (
          <div key={f.field} className="space-y-1">
            <HintedLabel htmlFor={`${idPrefix}-${f.field}`} hint={PAYROLL_HINTS[f.hint]}>{f.label}</HintedLabel>
            <Input id={`${idPrefix}-${f.field}`} inputMode="decimal" value={value[f.field]} onChange={(e) => set(f.field, e.target.value)} placeholder="Standard" autoComplete="off" />
          </div>
        ))}
      </fieldset>
    </div>
  );
}

/** A quick reason to tap, with words only when "Other" is chosen. Kept in the change history, never in notices. */
function ReasonPicker({ id, picks, pick, onPick, other, onOther }: { id: string; picks: readonly string[]; pick: string; onPick: (next: string) => void; other: string; onOther: (next: string) => void }) {
  return (
    <div className="space-y-1">
      <HintedLabel htmlFor={`${id}-pick`} hint={PAYROLL_HINTS.lineReason}>Reason</HintedLabel>
      <NativeSelect id={`${id}-pick`} value={pick} onChange={(e) => onPick(e.target.value)}>
        {picks.map((p) => (
          <option key={p} value={p}>
            {p}
          </option>
        ))}
      </NativeSelect>
      {pick === "Other" ? <Input id={`${id}-other`} aria-label="Reason, in your words" value={other} onChange={(e) => onOther(e.target.value)} maxLength={500} required /> : null}
    </div>
  );
}

const cutoffOptions = (choices: CutoffChoice[], mode: "start" | "end") => choices.map((c) => ({ value: mode === "start" ? c.start : c.end, label: c.label }));

/** Add a contractor's rate. If the person already has a rate for the same job it says so and points to Update rate instead of failing. */
export function AddContractorForm({ options, cutoffs, rows }: { options: RateOptions; cutoffs: CutoffChoice[]; rows: RateRow[] }) {
  const { run, pending } = useRun();
  const dialog = useFormDialog();
  const [employeeId, setEmployeeId] = useState("");
  const [fields, setFields] = useState<Fields>({
    clientId: "",
    alias: "",
    hoursPerDay: "8",
    paymentMethod: "remitly",
    effectiveFrom: cutoffs[0]?.start ?? "",
    monthly: "",
    basis: "monthly",
    perFte: "",
    fte: "",
    otRegular: "",
    otRestDay: "",
    otRestDayOver8: "",
  });
  const set = <K extends keyof Fields>(key: K, v: Fields[K]) => setFields({ ...fields, [key]: v });
  // Paying per FTE (internal team) suggests the alias "Internal team", and going back to a monthly rate takes back a suggestion nobody edited.
  const chooseBasis = (basis: Fields["basis"]) =>
    setFields((f) => ({ ...f, basis, alias: basis === "per_fte" ? (f.alias.trim() === "" ? INTERNAL_ALIAS : f.alias) : f.alias === INTERNAL_ALIAS ? "" : f.alias }));
  // The same test the server makes: the same job, and the other rate still in force on the day this one would start (a rate that stops later counts).
  const twin = employeeId
    ? rows.find(
        (r) =>
          (r.endsOn === null || r.endsOn >= fields.effectiveFrom) &&
          sameJob({ employeeId: r.employeeId, clientId: r.clientId, alias: r.alias }, { employeeId, clientId: fields.clientId || null, alias: fields.alias || null }),
      )
    : undefined;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => createPayLine({ employeeId, ...toInput(fields) }), "Rate added.", () => dialog?.close(true));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1 sm:col-span-2">
          <HintedLabel htmlFor="add-person" hint={PAYROLL_HINTS.linePerson}>Person</HintedLabel>
          <NativeSelect id="add-person" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} required>
            <option value="">Choose a person</option>
            {options.people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <HintedLabel htmlFor="add-client" hint={PAYROLL_HINTS.lineClient}>Client (optional)</HintedLabel>
          <NativeSelect id="add-client" value={fields.clientId} onChange={(e) => set("clientId", e.target.value)}>
            <option value="">No client</option>
            {options.clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <HintedLabel htmlFor="add-basis" hint={PAYROLL_HINTS.lineBasis}>How is this person paid?</HintedLabel>
          <NativeSelect id="add-basis" value={fields.basis} onChange={(e) => chooseBasis(e.target.value as Fields["basis"])}>
            <option value="monthly">Monthly rate</option>
            <option value="per_fte">Per FTE (internal team)</option>
          </NativeSelect>
        </div>
        {fields.basis === "monthly" ? (
          <>
            <div className="space-y-1">
              <HintedLabel htmlFor="add-monthly" hint={PAYROLL_HINTS.lineMonthly}>Monthly rate (pesos)</HintedLabel>
              <Input id="add-monthly" inputMode="decimal" value={fields.monthly} onChange={(e) => set("monthly", e.target.value)} placeholder="25,000.00" autoComplete="off" required />
            </div>
            <FteSelect id="add-fte" value={fields.fte} onChange={(v) => set("fte", v)} />
          </>
        ) : (
          <>
            <div className="space-y-1">
              <HintedLabel htmlFor="add-per-fte" hint={PAYROLL_HINTS.linePerFte}>Amount per FTE per cutoff (pesos)</HintedLabel>
              <Input id="add-per-fte" inputMode="decimal" value={fields.perFte} onChange={(e) => set("perFte", e.target.value)} placeholder="1,500.00" autoComplete="off" required />
            </div>
            <div className="space-y-1">
              <HintedLabel htmlFor="add-alias" hint={PAYROLL_HINTS.lineAlias}>Alias (optional)</HintedLabel>
              <Input id="add-alias" value={fields.alias} onChange={(e) => set("alias", e.target.value)} maxLength={80} />
            </div>
          </>
        )}
      </div>
      {twin ? (
        <Alert variant="info" role="status" className="rounded-lg p-3 text-sm">
          {twin.name} already has a rate for {twin.clientName ?? "no client"} ({rateText(twin)}){twin.endsOn ? `, which stops after ${twin.endsOn}` : ""}. To change it, close this window and use <strong>Update rate</strong> on that row. To pay them for a second role, give this one its own <strong>alias</strong>
          {fields.basis === "per_fte" ? "" : " (under More options)"}, for example {INTERNAL_ALIAS}. A second client gets its own rate here too.
        </Alert>
      ) : null}
      <CutoffPicker
        id="add-from"
        legend="Paying from"
        hint={PAYROLL_HINTS.lineStartsOn}
        options={cutoffOptions(cutoffs, "start")}
        value={fields.effectiveFrom}
        onChange={(v) => set("effectiveFrom", v)}
      />
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">More options (hours per day, alias, payment method, overtime)</summary>
        <div className="mt-3">
          <DetailFields value={fields} onChange={setFields} idPrefix="add" showFte={false} showAlias={fields.basis !== "per_fte"} />
        </div>
      </details>
      <Button type="submit" disabled={pending || !!twin || !employeeId}>
        Add contractor
      </Button>
    </form>
  );
}

/**
 * Give the contractor a new rate from a chosen cutoff, and if needed change how they are paid (monthly or per FTE), for example when someone
 * leaves the internal team. It is a new version of the same line, so it can never create a second line.
 */
export function UpdateRateForm({ row, options: lists, cutoffs, draftCutoffs = [] }: { row: RateRow; options: RateOptions; cutoffs: CutoffChoice[]; draftCutoffs?: CutoffChoice[] }) {
  const { run, pending } = useRun();
  const dialog = useFormDialog();
  const startable = startChoicesFor(cutoffs, row.effectiveFrom);
  const firstChoice = startable[0]?.start ?? row.effectiveFrom;
  const [monthly, setMonthly] = useState("");
  const [basis, setBasis] = useState<PayBasis>(row.basis);
  // Only used when the basis changes: the client and alias say which job the new rate is, and both are printed on the statement.
  const [clientId, setClientId] = useState(row.clientId ?? "");
  const [{ alias, fte }, setNames] = useState(() => basisDefaults(row, row.basis));
  const switched = basis !== row.basis;
  const [from, setFrom] = useState(firstChoice);
  const [pick, setPick] = useState<string>("Raise");
  const [other, setOther] = useState("");
  // A correction may also go back to a recent cutoff whose run is still a draft, so a raise counts in that run. That can be before this rate
  // began (a raise saved as its own rate part-way through the cutoff): the older rate for the same job then stops the day before.
  const backTo = draftCutoffs.filter((c) => c.start < row.effectiveFrom);
  const options = [...(pick === "Correction" ? cutoffOptions(backTo, "start") : []), ...cutoffOptions(startable, "start")];
  if (pick === "Correction" && !options.some((o) => o.value === row.effectiveFrom)) options.push({ value: row.effectiveFrom, label: `From when it started (${row.effectiveFrom})` });
  const backdated = from < row.effectiveFrom ? backTo.find((c) => c.start === from) : undefined;
  // The same figure is fine when it is moved back to an earlier cutoff (the rate was right, its date was late).
  const sameRate = !switched && !backdated && monthly.trim() !== "" && amount(monthly) === amount(row.monthly);
  const chooseBasis = (next: PayBasis) => {
    setBasis(next);
    setNames(basisDefaults(row, next));
    setClientId(row.clientId ?? "");
    setMonthly(""); // a monthly rate and an amount per FTE are very different figures
    if (next !== row.basis && pick === "Raise") setPick("New contract");
  };
  const reason = reasonText(pick, other);
  const choose = (next: string) => {
    setPick(next);
    if (next === "Correction") setFrom(row.effectiveFrom);
    else if (from <= row.effectiveFrom) setFrom(firstChoice); // a backdated cutoff is only for a correction
  };
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const fields = fieldsOf(row, from, monthly);
        const next: Fields = switched ? { ...fields, basis, monthly: basis === "monthly" ? monthly : "", perFte: basis === "per_fte" ? monthly : "", clientId, alias, fte } : fields;
        run(() => updatePayLine({ lineKey: row.lineKey, ...toInput(next), reason }), "Rate updated.", () => dialog?.close(true));
      }}
    >
      <p className="text-sm text-muted-foreground">
        Current rate: <span className="font-medium text-foreground tabular-nums">{row.monthly}</span> {row.basis === "per_fte" ? "per FTE per cutoff" : "a month"}, paid since {row.effectiveFrom}.
        {row.upcomingFrom ? ` A change from ${row.upcomingFrom} is already scheduled.` : ""}
      </p>
      <div className="space-y-1">
        <HintedLabel htmlFor={`upd-${row.lineKey}-basis`} hint={PAYROLL_HINTS.lineBasis}>How is this person paid?</HintedLabel>
        <NativeSelect id={`upd-${row.lineKey}-basis`} value={basis} onChange={(e) => chooseBasis(e.target.value as PayBasis)}>
          <option value="monthly">Monthly rate</option>
          <option value="per_fte">Per FTE (internal team)</option>
        </NativeSelect>
      </div>
      <div className="space-y-1">
        <HintedLabel htmlFor={`upd-${row.lineKey}-monthly`} hint={basis === "per_fte" ? PAYROLL_HINTS.linePerFte : PAYROLL_HINTS.lineMonthly}>
          {basis === "per_fte" ? "New amount per FTE per cutoff (pesos)" : "New monthly rate (pesos)"}
        </HintedLabel>
        <Input id={`upd-${row.lineKey}-monthly`} inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} placeholder={switched ? "" : row.monthly} autoComplete="off" required />
        {sameRate ? <p className="text-xs text-muted-foreground">That is the current rate.</p> : null}
      </div>
      {switched ? (
        <div className="space-y-2">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <HintedLabel htmlFor={`upd-${row.lineKey}-client`} hint={PAYROLL_HINTS.lineClient}>Client (optional)</HintedLabel>
              <NativeSelect id={`upd-${row.lineKey}-client`} value={clientId} onChange={(e) => setClientId(e.target.value)}>
                <option value="">No client</option>
                {/* A client that has since been archived is not in the list, but this rate still has it. */}
                {row.clientId && !lists.clients.some((c) => c.id === row.clientId) ? <option value={row.clientId}>{row.clientName}</option> : null}
                {lists.clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1">
              <HintedLabel htmlFor={`upd-${row.lineKey}-alias`} hint={PAYROLL_HINTS.lineAlias}>Alias (optional)</HintedLabel>
              <Input id={`upd-${row.lineKey}-alias`} value={alias} onChange={(e) => setNames({ alias: e.target.value, fte })} maxLength={80} />
            </div>
            {basis === "monthly" ? <FteSelect id={`upd-${row.lineKey}-fte`} value={fte} onChange={(v) => setNames({ alias, fte: v })} /> : null}
          </div>
          <Alert variant="info" role="status" className="rounded-lg p-3 text-sm">
            Both the client and the alias are printed on their statement. If {row.name} has another rate, give this one a client or an alias so the two stay separate.
            {basis === "monthly" ? " FTE 0 keeps this rate out of the total the internal team is paid on." : ""}
          </Alert>
        </div>
      ) : null}
      <ReasonPicker id={`upd-${row.lineKey}`} picks={UPDATE_REASONS} pick={pick} onPick={choose} other={other} onOther={setOther} />
      <CutoffPicker
        id={`upd-${row.lineKey}-from`}
        legend="Paying the new rate from"
        hint={PAYROLL_HINTS.lineStartsOn}
        options={options}
        value={from}
        onChange={setFrom}
        note={
          backdated
            ? `The ${backdated.range} run is still a draft. After saving, open it and choose Fill or update this run so it pays this rate.`
            : pick === "Correction"
              ? "A correction can replace the rate from when it started, so the old figure is no longer used."
              : "Pay runs already made are not changed."
        }
      />
      <Button type="submit" disabled={pending || sameRate || monthly.trim() === "" || reason === "" || from === ""}>
        Update rate
      </Button>
    </form>
  );
}

/** The rarely changed details of a rate (client, alias, hours, payment method, overtime). The monthly rate itself is changed with Update rate. */
export function EditDetailsForm({ row, options, cutoffs, draftCutoffs = [] }: { row: RateRow; options: RateOptions; cutoffs: CutoffChoice[]; draftCutoffs?: CutoffChoice[] }) {
  const { run, pending } = useRun();
  const dialog = useFormDialog();
  const startable = startChoicesFor(cutoffs, row.effectiveFrom);
  const firstChoice = startable[0]?.start ?? row.effectiveFrom;
  const [fields, setFields] = useState<Fields>(fieldsOf(row, firstChoice));
  const [pick, setPick] = useState<string>("Correction");
  const [other, setOther] = useState("");
  // A correction (a client set too late, say) may go back to a recent cutoff whose run is still a draft, as on Update rate.
  const backTo = pick === "Correction" ? draftCutoffs.filter((c) => c.start < row.effectiveFrom) : [];
  const choices = [...cutoffOptions(backTo, "start"), ...cutoffOptions(startable, "start")];
  if (!choices.some((o) => o.value === row.effectiveFrom)) choices.push({ value: row.effectiveFrom, label: `From when it started (${row.effectiveFrom})` });
  const backdated = backTo.find((c) => c.start === fields.effectiveFrom);
  const pickReason = (next: string) => {
    setPick(next);
    if (next !== "Correction" && fields.effectiveFrom < row.effectiveFrom) setFields({ ...fields, effectiveFrom: firstChoice });
  };
  const reason = reasonText(pick, other);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => updatePayLine({ lineKey: row.lineKey, ...toInput(fields), reason }), "Details saved.", () => dialog?.close(true));
      }}
    >
      <DetailFields value={fields} onChange={setFields} idPrefix={`det-${row.lineKey}`} withClient={options.clients} />
      <ReasonPicker id={`det-${row.lineKey}`} picks={DETAIL_REASONS} pick={pick} onPick={pickReason} other={other} onOther={setOther} />
      <CutoffPicker
        id={`det-${row.lineKey}-from`}
        legend="Applies from"
        hint={PAYROLL_HINTS.lineStartsOn}
        options={choices}
        value={fields.effectiveFrom}
        onChange={(v) => setFields({ ...fields, effectiveFrom: v })}
        note={
          backdated
            ? `From ${backdated.range} the rate will be ${rateText(row)}, as it is now. The ${backdated.range} run is still a draft. After saving, open it and choose Fill or update this run so it uses these details.`
            : undefined
        }
      />
      <Button type="submit" disabled={pending || reason === "" || fields.effectiveFrom === ""}>
        Save details
      </Button>
    </form>
  );
}

/** Stop paying: the last cutoff the contractor is paid for. The rate stays on record and later runs leave it out. */
export function StopPayingForm({ row, cutoffs }: { row: RateRow; cutoffs: CutoffChoice[] }) {
  const { run, pending } = useRun();
  const dialog = useFormDialog();
  const endable = cutoffs.filter((c) => c.end >= row.effectiveFrom);
  const [last, setLast] = useState(endable[0]?.end ?? row.effectiveFrom);
  const [pick, setPick] = useState<string>(STOP_REASONS[0]);
  const [other, setOther] = useState("");
  const reason = reasonText(pick, other);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => endPayLine({ lineKey: row.lineKey, endsOn: last, reason }), "Stopped. This rate won't be on later pay runs.", () => dialog?.close(true));
      }}
    >
      <CutoffPicker
        id={`stop-${row.lineKey}-date`}
        legend="Last cutoff paid"
        hint={PAYROLL_HINTS.lineLastDay}
        options={cutoffOptions(endable, "end")}
        value={last}
        onChange={setLast}
        note="They are paid for the whole cutoff you choose. Pay runs after it leave this rate out."
      />
      <ReasonPicker id={`stop-${row.lineKey}`} picks={STOP_REASONS} pick={pick} onPick={setPick} other={other} onOther={setOther} />
      <Button type="submit" variant="destructive" disabled={pending || reason === "" || last === ""}>
        Stop paying
      </Button>
    </form>
  );
}

/** Take away a rate that was added by mistake. Only offered while it has never been on a real pay run. */
export function RemoveRateForm({ row }: { row: RateRow }) {
  const { run, pending } = useRun();
  const dialog = useFormDialog();
  return (
    <div className="space-y-4">
      <p className="text-sm">
        This takes {row.name}&apos;s rate for {row.clientName ?? "no client"} ({rateText(row)}) off the Rates tab and off every draft pay run. It has never been on a real pay run. The change history keeps a record of it.
      </p>
      <p className="text-sm text-muted-foreground">If they were paid with this rate, use Stop paying instead.</p>
      <Button type="button" variant="destructive" disabled={pending} onClick={() => run(() => withdrawPayLine({ lineKey: row.lineKey, reason: "Added by mistake" }), "Rate removed.", () => dialog?.close(true))}>
        Remove this rate
      </Button>
    </div>
  );
}

/**
 * Takes doubled rates (the same person and client with overlapping dates, never paid) away automatically when a Preparer opens the Rates tab,
 * and again after a rate is added or changed. Shows a short note with where to restore them. It renders nothing.
 */
export function AutoTidy({ tidyKey }: { tidyKey: string }) {
  const { run } = useRun();
  const doneFor = useRef("");
  useEffect(() => {
    // One tidy for each different set of doubled rates: a new double is tidied, and one that cannot be removed does not loop.
    if (tidyKey === "" || doneFor.current === tidyKey) return;
    doneFor.current = tidyKey;
    run(
      () => tidyDoubledRates(),
      (d) => (d && d.removed > 0 ? `Removed ${d.removed} doubled ${d.removed === 1 ? "rate" : "rates"} automatically. Restore any of them under Removed rates.` : ""),
    );
  }, [tidyKey, run]);
  return null;
}

const removedText = (r: RemovedRateView) => `${r.clientName ?? "No client"}${r.alias ? ` (${r.alias})` : ""}: ${r.monthly.endsWith("per FTE") ? `${r.monthly} per cutoff` : r.monthly === "Can't be read" ? r.monthly : `${r.monthly} a month`}, since ${r.since}`;

/**
 * The doubled rates the tidy took away, grouped by contractor. Restore one contractor's, or all of them. A restored rate is left alone by the
 * tidy from then on (a real second role on the same client, for example).
 */
export function RemovedRatesForm() {
  const { run, pending } = useRun();
  const dialog = useFormDialog();
  const [rates, setRates] = useState<RemovedRateView[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    listRemovedRates()
      .then((r) => live && (r.ok ? setRates(r.data.rates) : setFailed(true)))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);
  const people = useMemo(() => {
    const byPerson = new Map<string, { name: string; rates: RemovedRateView[] }>();
    for (const r of rates ?? []) byPerson.set(r.employeeId, { name: r.name, rates: [...(byPerson.get(r.employeeId)?.rates ?? []), r] });
    return [...byPerson.values()];
  }, [rates]);
  const restore = (lineKeys: string[]) =>
    run(
      () => restoreTidiedRates({ lineKeys }),
      (d) => `Restored ${d?.restored ?? 0} ${d?.restored === 1 ? "rate" : "rates"}. The tidy will leave them alone.`,
      () => dialog?.close(true),
    );
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Two overlapping rates for the same person and client would be paid twice, so ELEVATE takes the older one away automatically (never one that was paid).
        Nothing is deleted. Restore a rate here if it is real, for example a second role on the same client; it will not be taken away again.
      </p>
      {failed ? (
        <Alert variant="warning" role="alert" className="rounded-lg p-3 text-sm">
          Could not load the removed rates. Try again.
        </Alert>
      ) : rates === null ? (
        <p className="text-sm" role="status">Loading…</p>
      ) : rates.length === 0 ? (
        <Alert variant="success" role="status" className="rounded-lg p-3 text-sm">
          Nothing has been removed automatically.
        </Alert>
      ) : (
        <>
          <ul className="max-h-[50vh] space-y-2 overflow-y-auto pr-1">
            {people.map((p) => (
              <li key={p.name + p.rates[0].lineKey} className="flex items-start justify-between gap-3 rounded-md border p-3 text-sm">
                <span className="space-y-1">
                  <span className="block font-medium">{p.name}</span>
                  {p.rates.map((r) => (
                    <span key={r.lineKey} className="block text-muted-foreground">
                      {removedText(r)}
                    </span>
                  ))}
                </span>
                <Button type="button" size="sm" variant="outline" disabled={pending} aria-label={`Restore ${p.name}'s removed rates`} onClick={() => restore(p.rates.map((r) => r.lineKey))}>
                  Restore
                </Button>
              </li>
            ))}
          </ul>
          <Button type="button" disabled={pending} onClick={() => restore((rates ?? []).map((r) => r.lineKey))}>
            Restore all ({rates.length})
          </Button>
        </>
      )}
    </div>
  );
}

/** Counts the stopped rates that were never paid, then takes them off the list. Paid ones stay: they are part of the pay history. */
export function RemoveStoppedForm() {
  const { run, pending } = useRun();
  const dialog = useFormDialog();
  const [count, setCount] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    removeStoppedRates({ apply: false })
      .then((r) => live && (r.ok ? setCount(r.data.count) : setFailed(true)))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        This takes stopped rates off the list when they were never on a real pay run. A stopped rate that was paid stays, because it is part of the pay history.
        Nothing is deleted: the change history keeps every removed rate.
      </p>
      {failed ? (
        <Alert variant="warning" role="alert" className="rounded-lg p-3 text-sm">
          Could not count the stopped rates. Try again.
        </Alert>
      ) : count === null ? (
        <p className="text-sm" role="status">Counting…</p>
      ) : count === 0 ? (
        <Alert variant="success" role="status" className="rounded-lg p-3 text-sm">
          No stopped rates to remove.
        </Alert>
      ) : (
        <p className="text-sm font-medium" role="status">
          {count} stopped {count === 1 ? "rate" : "rates"} will be removed.
        </p>
      )}
      <Button
        type="button"
        variant="destructive"
        disabled={pending || !count}
        onClick={() => run(() => removeStoppedRates({ apply: true }), (d) => `Removed ${d?.count ?? 0} stopped ${d?.count === 1 ? "rate" : "rates"}.`, () => dialog?.close(true))}
      >
        Remove stopped rates
      </Button>
    </div>
  );
}
