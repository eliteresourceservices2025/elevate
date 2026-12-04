"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormDialog, useFormDialog } from "@/components/form-dialog";
import { SelectField, TextField } from "@/components/form-fields";
import { TimeZonePicker } from "@/components/time-zone-picker";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useRun } from "@/modules/recruiting/components/use-run";
import { createDeal, createProspect, updateDeal, updateProspect } from "../actions";
import { DEAL_STATUSES, NOTE_MAX, PATIENT_WARNING, STATUS_LABELS, type DealStatus } from "../constants";

// The forms of the client pipeline: a client (prospect) and a deal. Each saves through its server action, which validates again.

export function NoteField({ id, label, value, onChange, rows = 3 }: { id: string; label: string; value: string; onChange: (v: string) => void; rows?: number }) {
  return (
    <div className="space-y-1.5 sm:col-span-2">
      <Label htmlFor={id}>{label}</Label>
      <Textarea id={id} rows={rows} maxLength={NOTE_MAX} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={`${id}-hint`} />
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        Private to the people who run the pipeline. {PATIENT_WARNING}
      </p>
    </div>
  );
}

export type ProspectValues = { businessName: string; contactName: string; address: string; phone: string; email: string; website: string; industry: string; timeZone: string; vasNeeded: string; notes: string };
const EMPTY_PROSPECT: ProspectValues = { businessName: "", contactName: "", address: "", phone: "", email: "", website: "", industry: "", timeZone: "", vasNeeded: "", notes: "" };

function ProspectForm({ prospectId, initial, timeZones, industries }: { prospectId?: string; initial?: ProspectValues; timeZones: readonly string[]; industries: readonly string[] }) {
  const router = useRouter();
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [v, setV] = useState<ProspectValues>(initial ?? EMPTY_PROSPECT);
  const [withDeal, setWithDeal] = useState(!prospectId);
  const [deal, setDeal] = useState<{ roleTitle: string; vaCount: string; status: DealStatus; statusOn: string }>({ roleTitle: "", vaCount: "1", status: "initial_meeting", statusOn: "" });
  const set = (k: keyof ProspectValues) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });

  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (prospectId) {
          run(() => updateProspect({ prospectId, ...v }), "Client saved.", () => void dialog?.close(true));
        } else {
          run(
            () => createProspect({ ...v, firstDeal: withDeal ? deal : null }),
            "Client added.",
            (d) => {
              void dialog?.close(true);
              if (d?.prospectId) router.push(`/client-pipeline/${d.prospectId}`);
            },
          );
        }
      }}
    >
      <div className="sm:col-span-2">
        <TextField id="cp-name" label="Client business name" value={v.businessName} onChange={set("businessName")} required maxLength={120} />
      </div>
      <TextField id="cp-contact" label="Contact person" value={v.contactName} onChange={set("contactName")} maxLength={120} />
      <TextField id="cp-phone" label="Contact number" type="tel" value={v.phone} onChange={set("phone")} maxLength={40} />
      <TextField id="cp-email" label="Email address" type="email" value={v.email} onChange={set("email")} maxLength={200} />
      <TextField id="cp-website" label="Website" value={v.website} onChange={set("website")} maxLength={200} placeholder="example.com" />
      <div className="sm:col-span-2">
        <TextField id="cp-address" label="Address" value={v.address} onChange={set("address")} maxLength={300} />
      </div>
      <div>
        <TextField id="cp-industry" label="Industry" value={v.industry} onChange={set("industry")} maxLength={80} list="cp-industries" placeholder="Healthcare" />
        <datalist id="cp-industries">
          {industries.map((i) => (
            <option key={i} value={i} />
          ))}
        </datalist>
      </div>
      <TimeZonePicker id="cp-zone" value={v.timeZone} onChange={(timeZone) => setV({ ...v, timeZone })} options={timeZones} />
      <TextField id="cp-vas-needed" label="How many VAs needed" value={v.vasNeeded} onChange={set("vasNeeded")} inputMode="decimal" hint="For the whole client. A whole number or a half; leave empty if not known yet." />
      <NoteField id="cp-notes" label="Notes" value={v.notes} onChange={(notes) => setV({ ...v, notes })} />

      {!prospectId ? (
        <fieldset className="space-y-3 rounded-lg border p-3 sm:col-span-2">
          <legend className="px-1 text-sm font-medium">First deal</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={withDeal} onChange={(e) => setWithDeal(e.target.checked)} className="size-4" />
            Add the client&apos;s first request now
          </label>
          {withDeal ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField id="cp-role" label="Role" value={deal.roleTitle} onChange={(e) => setDeal({ ...deal, roleTitle: e.target.value })} required maxLength={120} placeholder="Medical VA, full time" />
              <TextField id="cp-vas" label="VAs for this request" value={deal.vaCount} onChange={(e) => setDeal({ ...deal, vaCount: e.target.value })} required inputMode="decimal" hint="A whole number or a half, like 0.5 for part time." />
              <SelectField id="cp-status" label="Status" value={deal.status} onChange={(e) => setDeal({ ...deal, status: e.target.value as DealStatus })}>
                {DEAL_STATUSES.filter((s) => s !== "placed").map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </option>
                ))}
              </SelectField>
              <TextField id="cp-status-on" label="Since" type="date" value={deal.statusOn} onChange={(e) => setDeal({ ...deal, statusOn: e.target.value })} hint="Leave empty for today." />
            </div>
          ) : null}
        </fieldset>
      ) : null}

      <Button type="submit" disabled={pending || !v.businessName.trim()} className="sm:justify-self-start">
        {prospectId ? "Save client" : "Add client"}
      </Button>
    </form>
  );
}

export function NewProspectDialog({ timeZones, industries }: { timeZones: readonly string[]; industries: readonly string[] }) {
  return (
    <FormDialog label="Add client" title="Add a client" description="A business you are talking to about VAs. Add its first request now or later." size="lg">
      <ProspectForm timeZones={timeZones} industries={industries} />
    </FormDialog>
  );
}

export function EditProspectDialog({ prospectId, initial, timeZones, industries }: { prospectId: string; initial: ProspectValues; timeZones: readonly string[]; industries: readonly string[] }) {
  return (
    <FormDialog label="Edit details" variant="outline" title="Edit client details" size="lg">
      <ProspectForm prospectId={prospectId} initial={initial} timeZones={timeZones} industries={industries} />
    </FormDialog>
  );
}

export type DealValues = { roleTitle: string; roleNotes: string; vaCount: string; expectedStartDate: string; nextFollowUpDate: string };

function DealForm({ prospectId, dealId, initial }: { prospectId: string; dealId?: string; initial?: DealValues }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [v, setV] = useState<DealValues>(initial ?? { roleTitle: "", roleNotes: "", vaCount: "1", expectedStartDate: "", nextFollowUpDate: "" });
  const [status, setStatus] = useState<DealStatus>("initial_meeting");
  const [statusOn, setStatusOn] = useState("");
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (dealId) run(() => updateDeal({ dealId, ...v }), "Deal saved.", () => void dialog?.close(true));
        else run(() => createDeal({ prospectId, ...v, status, statusOn }), "Deal added.", () => void dialog?.close(true));
      }}
    >
      <TextField id="cd-role" label="Role" value={v.roleTitle} onChange={(e) => setV({ ...v, roleTitle: e.target.value })} required maxLength={120} placeholder="Medical VA, full time" />
      <TextField id="cd-vas" label="VAs for this request" value={v.vaCount} onChange={(e) => setV({ ...v, vaCount: e.target.value })} required inputMode="decimal" hint="A whole number or a half, like 0.5 for part time." />
      <TextField id="cd-start" label="Expected start date" type="date" value={v.expectedStartDate} onChange={(e) => setV({ ...v, expectedStartDate: e.target.value })} />
      <TextField id="cd-follow" label="Next follow-up" type="date" value={v.nextFollowUpDate} onChange={(e) => setV({ ...v, nextFollowUpDate: e.target.value })} hint="You get a reminder in ELEVATE on that day." />
      {!dealId ? (
        <>
          <SelectField id="cd-status" label="Status" value={status} onChange={(e) => setStatus(e.target.value as DealStatus)}>
            {DEAL_STATUSES.filter((s) => s !== "placed").map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </SelectField>
          <TextField id="cd-status-on" label="Since" type="date" value={statusOn} onChange={(e) => setStatusOn(e.target.value)} hint="Leave empty for today." />
        </>
      ) : null}
      <NoteField id="cd-notes" label="About this request" value={v.roleNotes} onChange={(roleNotes) => setV({ ...v, roleNotes })} />
      <Button type="submit" disabled={pending || !v.roleTitle.trim()} className="sm:justify-self-start">
        {dealId ? "Save deal" : "Add deal"}
      </Button>
    </form>
  );
}

export function NewDealDialog({ prospectId }: { prospectId: string }) {
  return (
    <FormDialog label="Add deal" variant="outline" title="Add a deal" description="Another request from this client: a role, how many VAs, and where it stands." size="lg">
      <DealForm prospectId={prospectId} />
    </FormDialog>
  );
}

export function EditDealDialog({ prospectId, dealId, initial }: { prospectId: string; dealId: string; initial: DealValues }) {
  return (
    <FormDialog label="Edit" variant="outline" triggerSize="sm" title="Edit deal" size="lg">
      <DealForm prospectId={prospectId} dealId={dealId} initial={initial} />
    </FormDialog>
  );
}
