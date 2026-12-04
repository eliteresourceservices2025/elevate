"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useAsk } from "@/components/confirm-dialog";
import { useFormDialog } from "@/components/form-dialog";
import { SelectField, TextField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { useRun } from "@/modules/recruiting/components/use-run";
import { archiveApplicant, eraseApplicant, recordConsent, restoreApplicant, setApplicantStatus, setFolderMembers, withdrawConsent } from "../actions";
import { CONSENT_METHODS, CONSENT_METHOD_LABELS, POOL_STATUSES, POOL_STATUS_LABELS, type ConsentMethod, type PoolStatus } from "../constants";
import type { FolderCount } from "../queries";

/** Change the status, with an optional note kept in the history. */
export function StatusForm({ applicantId, current }: { applicantId: string; current: PoolStatus }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [status, setStatus] = useState<PoolStatus>(current === "active_pool" ? "pending_system_check" : "active_pool");
  const [note, setNote] = useState("");
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => setApplicantStatus({ applicantId, status, note }), `Status set to ${POOL_STATUS_LABELS[status]}`, () => void dialog?.close(true));
      }}
    >
      <SelectField id="status-to" label="New status" value={status} onChange={(e) => setStatus(e.target.value as PoolStatus)}>
        {POOL_STATUSES.filter((s) => s !== current).map((s) => (
          <option key={s} value={s}>
            {POOL_STATUS_LABELS[s]}
          </option>
        ))}
      </SelectField>
      {status === "active_pool" ? <p className="text-sm text-muted-foreground">Active pool means they passed the initial interview and system check. This records it.</p> : null}
      <TextField id="status-note" label="Note (optional)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Passed the client interview" />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          Save status
        </Button>
      </div>
    </form>
  );
}

/** HR marks that the person passed the initial interview and system check: this moves them to Active pool (kept in the status history). */
export function PassedChecksForm({ applicantId }: { applicantId: string }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [note, setNote] = useState("");
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => setApplicantStatus({ applicantId, status: "active_pool", note }), `Marked passed. Status set to ${POOL_STATUS_LABELS.active_pool}`, () => void dialog?.close(true));
      }}
    >
      <p className="text-sm">This moves them to {POOL_STATUS_LABELS.active_pool}. It is kept in the status history with your name and the date.</p>
      <TextField id="passed-note" label="Remark (optional)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Internet 50 Mbps, headset ready" />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          Mark as passed
        </Button>
      </div>
    </form>
  );
}

/** HR records the day the applicant agreed and how. It lasts 12 months. */
export function ConsentForm({ applicantId, today }: { applicantId: string; today: string }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [method, setMethod] = useState<ConsentMethod>("phone");
  const [at, setAt] = useState(today);
  const [agreed, setAgreed] = useState(false);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!agreed) return;
        run(() => recordConsent({ applicantId, method, at }), "Consent recorded", () => void dialog?.close(true));
      }}
    >
      <label htmlFor="consent-agreed" className="flex items-start gap-2 text-sm">
        <input id="consent-agreed" type="checkbox" required checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 size-4 accent-primary" />
        The applicant agreed to be kept in our pool and to have their profile, resume and video shared with clients.
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField id="consent-method" label="How they agreed" value={method} onChange={(e) => setMethod(e.target.value as ConsentMethod)}>
          {CONSENT_METHODS.map((m) => (
            <option key={m} value={m}>
              {CONSENT_METHOD_LABELS[m]}
            </option>
          ))}
        </SelectField>
        <TextField id="consent-at" label="When they agreed" type="date" required max={today} value={at} onChange={(e) => setAt(e.target.value)} />
      </div>
      <div className="flex justify-end">
        <Button type="submit" disabled={pending || !agreed}>
          Record consent
        </Button>
      </div>
    </form>
  );
}

export function WithdrawConsentButton({ applicantId }: { applicantId: string }) {
  const { run, pending } = useRun();
  const ask = useAsk();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={async () => {
        if (!(await ask("Withdraw their consent? They can no longer be shared with clients until it is recorded again."))) return;
        run(() => withdrawConsent({ applicantId }), "Consent withdrawn");
      }}
    >
      Withdraw consent
    </Button>
  );
}

/** Tick the folders this person belongs in. */
export function FolderPicker({ applicantId, folders, memberOf }: { applicantId: string; folders: FolderCount[]; memberOf: string[] }) {
  const { run, pending } = useRun();
  const [chosen, setChosen] = useState(new Set(memberOf));
  if (folders.length === 0) return <p className="text-sm text-muted-foreground">No folders yet. Add one from the applicant pool page.</p>;
  const changed = folders.some((f) => chosen.has(f.id) !== memberOf.includes(f.id));
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const changes = folders.filter((f) => chosen.has(f.id) !== memberOf.includes(f.id));
        run(async () => {
          for (const f of changes) {
            const r = await setFolderMembers({ folderId: f.id, add: chosen.has(f.id) ? [applicantId] : [], remove: chosen.has(f.id) ? [] : [applicantId] });
            if (!r.ok) return r;
          }
          return { ok: true };
        }, "Folders saved");
      }}
    >
      <fieldset className="space-y-2">
        <legend className="sr-only">Folders</legend>
        {folders.map((f) => (
          <label key={f.id} htmlFor={`folder-${f.id}`} className="flex items-center gap-2 text-sm">
            <input
              id={`folder-${f.id}`}
              type="checkbox"
              checked={chosen.has(f.id)}
              onChange={(e) => {
                const next = new Set(chosen);
                if (e.target.checked) next.add(f.id);
                else next.delete(f.id);
                setChosen(next);
              }}
              className="size-4 accent-primary"
            />
            {f.name}
            {f.clientName ? <span className="text-muted-foreground">({f.clientName})</span> : null}
          </label>
        ))}
      </fieldset>
      <Button type="submit" size="sm" variant="outline" disabled={pending || !changed}>
        Save folders
      </Button>
    </form>
  );
}

export function ArchiveButton({ applicantId, archived }: { applicantId: string; archived: boolean }) {
  const { run, pending } = useRun();
  const ask = useAsk();
  return (
    <Button
      type="button"
      variant="outline"
      disabled={pending}
      onClick={async () => {
        if (archived) return run(() => restoreApplicant({ applicantId }), "Restored to the pool");
        if (!(await ask("Archive this person? They leave the list but nothing is deleted, and you can restore them."))) return;
        run(() => archiveApplicant({ applicantId }), "Archived");
      }}
    >
      {archived ? "Restore" : "Archive"}
    </Button>
  );
}

/** A privacy request: blanks their personal data for good. */
export function EraseForm({ applicantId }: { applicantId: string }) {
  const { run, pending, router } = useRun();
  const nav = useRouter();
  const [confirm, setConfirm] = useState("");
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => eraseApplicant({ applicantId, confirm }), "Personal data erased", () => {
          nav.push("/talent-pool");
          router.refresh();
        });
      }}
    >
      <p className="text-sm">Their name, contact details, notes and consent are removed for good. Only their status changes stay, with no name or notes. This cannot be undone.</p>
      <TextField id="erase-confirm" label="Type ERASE to confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
      <div className="flex justify-end">
        <Button type="submit" variant="destructive" disabled={pending || confirm !== "ERASE"}>
          Erase personal data
        </Button>
      </div>
    </form>
  );
}
