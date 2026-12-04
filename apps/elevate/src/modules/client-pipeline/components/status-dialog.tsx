"use client";

import { X } from "lucide-react";
import { useState } from "react";
import { FormDialog, useFormDialog } from "@/components/form-dialog";
import { SelectField, TextField } from "@/components/form-fields";
import { PersonPicker, type PickerOption } from "@/components/person-picker";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useRun } from "@/modules/recruiting/components/use-run";
import { changeDealStatus } from "../actions";
import { DEAL_STATUSES, STATUS_LABELS, type DealStatus } from "../constants";
import { NoteField } from "./pipeline-forms";

export type StatusDealInfo = {
  dealId: string;
  businessName: string;
  roleTitle: string;
  status: DealStatus;
  /** The prospect is already linked to a client in People. */
  hasClient: boolean;
  /** The prospect has a time zone (needed to create its client). */
  hasTimeZone: boolean;
};

export type PipelineOptions = { people: PickerOption[]; clients: PickerOption[]; canOpenRecruiting: boolean; canOpenPeople: boolean; canAssignClients: boolean };

function StatusForm({ deal, initialStatus, options, today }: { deal: StatusDealInfo; initialStatus: DealStatus; options: PipelineOptions; today: string }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [status, setStatus] = useState<DealStatus>(initialStatus);
  const [happenedOn, setHappenedOn] = useState(today);
  const [note, setNote] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [pickerValue, setPickerValue] = useState<string | undefined>(undefined);
  const [clientChoice, setClientChoice] = useState<"later" | "existing" | "create">(deal.hasClient ? "later" : deal.hasTimeZone ? "create" : "later");
  const [clientId, setClientId] = useState("");
  const placing = status === "placed";
  const nameOf = (id: string) => options.people.find((p) => p.id === id)?.label ?? "Someone";

  const addPicked = (id: string | undefined) => {
    setPickerValue(id);
    if (id && options.people.some((p) => p.id === id) && !picked.includes(id)) {
      setPicked([...picked, id]);
      setPickerValue(undefined);
    }
  };

  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () =>
            changeDealStatus({
              dealId: deal.dealId,
              status,
              happenedOn,
              note,
              employeeIds: placing ? picked : [],
              clientId: placing && clientChoice === "existing" ? clientId : null,
              createClient: placing && clientChoice === "create",
            }),
          `Moved to ${STATUS_LABELS[status]}.`,
          () => void dialog?.close(true),
        );
      }}
    >
      <p className="text-sm text-muted-foreground sm:col-span-2">
        {deal.businessName}: {deal.roleTitle}. Now: {STATUS_LABELS[deal.status]}. The history keeps every step.
      </p>
      <SelectField id="sd-status" label="New status" value={status} onChange={(e) => setStatus(e.target.value as DealStatus)}>
        {DEAL_STATUSES.map((s) => (
          <option key={s} value={s}>
            {STATUS_LABELS[s]}
          </option>
        ))}
      </SelectField>
      <TextField id="sd-date" label="Date it happened" type="date" value={happenedOn} max={today} onChange={(e) => setHappenedOn(e.target.value)} required />
      <NoteField id="sd-note" label={status === "waiting_for_contract" ? "Note (shown when someone points at the status)" : "Note"} value={note} onChange={setNote} />

      {placing ? (
        <fieldset className="space-y-3 rounded-lg border p-3 sm:col-span-2">
          <legend className="px-1 text-sm font-medium">Who was placed</legend>
          <PersonPicker id="sd-person" label="Add a VA from People" options={options.people} value={pickerValue} onChange={addPicked} hint="Type a name and choose it. Add as many as were placed." />
          {picked.length > 0 ? (
            <ul className="flex flex-wrap gap-2" aria-label="VAs to place">
              {picked.map((id) => (
                <li key={id} className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-sm">
                  {nameOf(id)}
                  <button type="button" className="rounded-full p-0.5 hover:bg-secondary" aria-label={`Remove ${nameOf(id)}`} onClick={() => setPicked(picked.filter((x) => x !== id))}>
                    <X className="size-3.5" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {options.canAssignClients
              ? "Placing does not assign the VA to the client in People. After you save, use Assign to client next to their name on the deal."
              : "Placing does not assign the VA to the client in People: HR does that on the person's Employment tab."}
          </p>
        </fieldset>
      ) : null}

      {placing && !deal.hasClient ? (
        <fieldset className="space-y-3 rounded-lg border p-3 sm:col-span-2">
          <legend className="px-1 text-sm font-medium">Client in People</legend>
          <p className="text-xs text-muted-foreground">Schedules, clock-in and invoices use the client list in People. Link this client to it now or later.</p>
          <div className="space-y-2 text-sm">
            <label className="flex items-center gap-2">
              <input type="radio" name="sd-client" className="size-4" checked={clientChoice === "create"} onChange={() => setClientChoice("create")} disabled={!deal.hasTimeZone} />
              Create it from this client&apos;s name and time zone
            </label>
            {!deal.hasTimeZone ? <p className="pl-6 text-xs text-muted-foreground">Set the client&apos;s time zone first (Edit details).</p> : null}
            <label className="flex items-center gap-2">
              <input type="radio" name="sd-client" className="size-4" checked={clientChoice === "existing"} onChange={() => setClientChoice("existing")} disabled={options.clients.length === 0} />
              It is already in People
            </label>
            {clientChoice === "existing" ? (
              <SelectField id="sd-client-id" label="Client in People" value={clientId} onChange={(e) => setClientId(e.target.value)} required>
                <option value="">Choose a client</option>
                {options.clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </SelectField>
            ) : null}
            <label className="flex items-center gap-2">
              <input type="radio" name="sd-client" className="size-4" checked={clientChoice === "later"} onChange={() => setClientChoice("later")} />
              Later
            </label>
          </div>
        </fieldset>
      ) : null}

      {status === deal.status ? <Alert variant="muted" className="sm:col-span-2">The deal is already at this status. Saving adds the date and note to its history.</Alert> : null}
      <Button type="submit" disabled={pending} className="sm:justify-self-start">
        Save status
      </Button>
    </form>
  );
}

/** "Change status" on a deal, or opened by the board when a card is dropped on another column (controlled). */
export function StatusDialog({
  deal,
  initialStatus,
  options,
  today,
  open,
  onOpenChange,
}: {
  deal: StatusDealInfo;
  initialStatus?: DealStatus;
  options: PipelineOptions;
  today: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const controlled = open !== undefined;
  return (
    <FormDialog label="Change status" triggerSize="sm" variant="outline" title="Change the status" size="lg" open={open} onOpenChange={onOpenChange} hideTrigger={controlled}>
      <StatusForm key={`${deal.dealId}-${initialStatus ?? deal.status}`} deal={deal} initialStatus={initialStatus ?? deal.status} options={options} today={today} />
    </FormDialog>
  );
}
