"use client";

import { useState } from "react";
import { useFormDialog } from "@/components/form-dialog";
import { SelectField, TextField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useRun } from "@/modules/recruiting/components/use-run";
import { saveApplicant } from "../actions";
import { POOL_SOURCES, POOL_SOURCE_LABELS, POOL_STATUSES, POOL_STATUS_LABELS, type PoolSource, type PoolStatus } from "../constants";

export type ApplicantDraft = {
  id?: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  location: string | null;
  positions: string | null;
  source: PoolSource | null;
  sourceDetail: string | null;
  bsnRn: boolean;
  discDone: boolean;
  offerNote: string | null;
  available: boolean | null;
  notes: string | null;
  /** The record as the form loaded it, so a save never overwrites a change someone else made since. */
  updatedAt?: Date;
};

const EMPTY: ApplicantDraft = { fullName: "", email: null, phone: null, location: null, positions: null, source: null, sourceDetail: null, bsnRn: false, discDone: false, offerNote: null, available: null, notes: null };

/** Add someone to the pool, or edit their details. A new person also gets a starting status. */
export function ApplicantForm({ initial, onSaved }: { initial?: ApplicantDraft; onSaved?: (id: string) => void }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const editing = Boolean(initial?.id);
  const start = initial ?? EMPTY;
  const [status, setStatus] = useState<PoolStatus>("pending_vr");

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const s = (k: string) => String(f.get(k) ?? "");
    const avail = s("available");
    const input = {
      id: initial?.id,
      loadedAt: editing && initial?.updatedAt ? new Date(initial.updatedAt).toISOString() : undefined,
      fullName: s("fullName"),
      email: s("email"),
      phone: s("phone"),
      location: s("location"),
      positions: s("positions"),
      source: s("source"),
      sourceDetail: s("sourceDetail"),
      bsnRn: f.get("bsnRn") === "on",
      discDone: f.get("discDone") === "on",
      offerNote: s("offerNote"),
      available: avail === "yes" ? true : avail === "no" ? false : null,
      availabilityAsked: f.get("availabilityAsked") === "on",
      notes: s("notes"),
      ...(editing ? {} : { status }),
    };
    run<{ id: string }>(
      () => saveApplicant(input),
      editing ? "Details saved" : "Added to the pool",
      (data) => {
        void dialog?.close(true);
        if (data) onSaved?.(data.id);
      },
    );
  }

  const p = editing ? "edit" : "new";
  return (
    <form onSubmit={submit} onChange={() => dialog?.setDirty(true)} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField id={`${p}-name`} name="fullName" label="Full name" required minLength={2} maxLength={120} defaultValue={start.fullName} autoComplete="off" />
        <TextField id={`${p}-email`} name="email" label="Email" type="email" maxLength={200} defaultValue={start.email ?? ""} autoComplete="off" />
        <TextField id={`${p}-phone`} name="phone" label="Contact number" maxLength={40} defaultValue={start.phone ?? ""} placeholder="63 917 000 0000" autoComplete="off" />
        <TextField id={`${p}-location`} name="location" label="Location" maxLength={120} defaultValue={start.location ?? ""} placeholder="Taytay, Rizal" />
        <TextField id={`${p}-positions`} name="positions" label="Positions they fit" maxLength={200} defaultValue={start.positions ?? ""} placeholder="Medical VA / Prior auth" />
        {editing ? null : (
          <SelectField id={`${p}-status`} name="status" label="Status" value={status} onChange={(e) => setStatus(e.target.value as PoolStatus)}>
            {POOL_STATUSES.map((st) => (
              <option key={st} value={st}>
                {POOL_STATUS_LABELS[st]}
              </option>
            ))}
          </SelectField>
        )}
        <SelectField id={`${p}-source`} name="source" label="Where they came from" defaultValue={start.source ?? ""}>
          <option value="">Not said</option>
          {POOL_SOURCES.map((src) => (
            <option key={src} value={src}>
              {POOL_SOURCE_LABELS[src]}
            </option>
          ))}
        </SelectField>
        <TextField id={`${p}-source-detail`} name="sourceDetail" label="Referred by or other detail" maxLength={120} defaultValue={start.sourceDetail ?? ""} />
        <SelectField id={`${p}-available`} name="available" label="Available to start?" defaultValue={start.available === true ? "yes" : start.available === false ? "no" : ""}>
          <option value="">Not asked yet</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </SelectField>
        <TextField id={`${p}-offer`} name="offerNote" label="Rate discussed (note)" maxLength={200} defaultValue={start.offerNote ?? ""} hint="A short note only." />
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <label htmlFor={`${p}-bsn`} className="flex items-center gap-2 text-sm">
          <input id={`${p}-bsn`} name="bsnRn" type="checkbox" defaultChecked={start.bsnRn} className="size-4 accent-primary" />
          BSN or RN
        </label>
        <label htmlFor={`${p}-disc`} className="flex items-center gap-2 text-sm">
          <input id={`${p}-disc`} name="discDone" type="checkbox" defaultChecked={start.discDone} className="size-4 accent-primary" />
          DISC done
        </label>
        {editing && start.available !== null ? (
          <label htmlFor={`${p}-asked`} className="flex items-center gap-2 text-sm">
            <input id={`${p}-asked`} name="availabilityAsked" type="checkbox" className="size-4 accent-primary" />
            Asked about availability again today
          </label>
        ) : null}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-notes`}>Notes</Label>
        <Textarea id={`${p}-notes`} name="notes" maxLength={4000} rows={4} defaultValue={start.notes ?? ""} placeholder="Years of experience, EMRs used, communication skills" />
        <p className="text-xs text-muted-foreground">Never write client or patient details here.</p>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="submit" disabled={pending}>
          {editing ? "Save details" : "Add to the pool"}
        </Button>
      </div>
    </form>
  );
}
