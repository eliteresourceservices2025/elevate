"use client";

import { useState } from "react";
import { Copy } from "lucide-react";
import { useAsk } from "@/components/confirm-dialog";
import { toast } from "@/components/feedback-dialog";
import { useFormDialog } from "@/components/form-dialog";
import { SelectField, TextField } from "@/components/form-fields";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useRun } from "@/modules/recruiting/components/use-run";
import { SHARE_DEFAULT_DAYS, SHARE_MAX_DAYS, SHARE_MIN_DAYS } from "../constants";
import { createShare, extendShare, removeShareItem, revokeShare, rotateShareLink, updateShare } from "../share-actions";

type Choice = { id: string; name: string };

/** The full link, shown once (it is not stored), with a copy button. */
export function LinkReveal({ url, onDone }: { url: string; onDone?: () => void }) {
  return (
    <Alert variant="success" className="space-y-3">
      <p className="text-sm font-medium">Copy the link now and send it to the client. For safety it is shown only this once; if it is lost, make a new link from the link&apos;s page.</p>
      <div className="flex flex-wrap items-center gap-2">
        <input readOnly aria-label="Client link" value={url} onFocus={(e) => e.currentTarget.select()} className="h-(--control-h-sm) min-w-0 flex-1 rounded-md border bg-background px-2 font-mono text-xs" />
        <Button
          type="button"
          size="sm"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              toast.success("Link copied.");
            } catch {
              toast.error("Could not copy. Select the link and copy it instead.");
            }
          }}
        >
          <Copy aria-hidden /> Copy link
        </Button>
        {onDone ? (
          <Button type="button" size="sm" variant="outline" onClick={onDone}>
            Done
          </Button>
        ) : null}
      </div>
    </Alert>
  );
}

type Settings = { title: string; clientId: string; clientLabel: string; message: string; showContact: boolean };

/** The fields a link has: title, client (from the list, or typed), a message for the client and the contact switch. */
function SettingsFields({ prefix, clients, value, onChange }: { prefix: string; clients: Choice[]; value: Settings; onChange: (v: Settings) => void }) {
  return (
    <>
      <TextField id={`${prefix}-title`} label="Link name" required maxLength={120} value={value.title} onChange={(e) => onChange({ ...value, title: e.target.value })} placeholder="Medical VA for Acme Clinic" hint="The client sees this as the page title." />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField id={`${prefix}-client`} label="Client (optional)" value={value.clientId} onChange={(e) => onChange({ ...value, clientId: e.target.value })}>
          <option value="">Not in the list</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </SelectField>
        {value.clientId ? null : <TextField id={`${prefix}-client-label`} label="Client name (optional)" maxLength={120} value={value.clientLabel} onChange={(e) => onChange({ ...value, clientLabel: e.target.value })} placeholder="A new client" />}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${prefix}-message`}>Message to the client (optional)</Label>
        <Textarea id={`${prefix}-message`} maxLength={1000} rows={3} value={value.message} onChange={(e) => onChange({ ...value, message: e.target.value })} placeholder="Here are three applicants for the prior authorization role." />
      </div>
      <label htmlFor={`${prefix}-contact`} className="flex items-center gap-2 text-sm">
        <input id={`${prefix}-contact`} type="checkbox" className="size-4 accent-primary" checked={value.showContact} onChange={(e) => onChange({ ...value, showContact: e.target.checked })} />
        Show their email and phone number to the client
      </label>
    </>
  );
}

const blank: Settings = { title: "", clientId: "", clientLabel: "", message: "", showContact: true };

/** A new client link for the people ticked in the pool list. The link is shown once when it is made. */
export function NewShareForm({ applicantIds, clients, onMade }: { applicantIds: string[]; clients: Choice[]; onMade: (url: string) => void }) {
  const { run, pending } = useRun();
  const [v, setV] = useState<Settings>(blank);
  const [days, setDays] = useState(String(SHARE_DEFAULT_DAYS));
  return (
    <form
      className="space-y-4"
      aria-label="New client link"
      onSubmit={(e) => {
        e.preventDefault();
        run<{ id: string; url: string }>(() => createShare({ ...v, days: Number(days), applicantIds }), `Link made for ${applicantIds.length === 1 ? "1 person" : `${applicantIds.length} people`}`, (d) => d && onMade(d.url));
      }}
    >
      <SettingsFields prefix="share-new" clients={clients} value={v} onChange={setV} />
      <TextField id="share-new-days" label="Works for (days)" type="number" required min={SHARE_MIN_DAYS} max={SHARE_MAX_DAYS} value={days} onChange={(e) => setDays(e.target.value)} className="max-w-32" />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending || applicantIds.length === 0}>
          Make the link
        </Button>
      </div>
    </form>
  );
}

/** Changing a link's name, client, message or contact switch. */
export function ShareSettingsForm({ id, clients, initial }: { id: string; clients: Choice[]; initial: Settings }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [v, setV] = useState<Settings>(initial);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => updateShare({ id, ...v }), "Saved", () => void dialog?.close(true));
      }}
    >
      <SettingsFields prefix={`share-${id}`} clients={clients} value={v} onChange={setV} />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          Save
        </Button>
      </div>
    </form>
  );
}

export function ExtendShareForm({ id }: { id: string }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [days, setDays] = useState(String(SHARE_DEFAULT_DAYS));
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => extendShare({ id, days: Number(days) }), "Link extended", () => void dialog?.close(true));
      }}
    >
      <TextField id={`share-${id}-extend`} label="Works for (days from now)" type="number" required min={SHARE_MIN_DAYS} max={SHARE_MAX_DAYS} value={days} onChange={(e) => setDays(e.target.value)} />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          Extend
        </Button>
      </div>
    </form>
  );
}

/** A new secret for the link (the old one stops working at once), and turning it off for good. */
export function ShareLinkControls({ id, off }: { id: string; off: boolean }) {
  const { run, pending } = useRun();
  const ask = useAsk();
  const [url, setUrl] = useState<string | null>(null);
  if (off) return null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={async () => {
            if (!(await ask("Make a new link? The link you sent before stops working at once, and you send the client the new one."))) return;
            run<{ url: string }>(() => rotateShareLink({ id }), "New link made", (d) => d && setUrl(d.url));
          }}
        >
          Make a new link
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={async () => {
            if (!(await ask("Turn this link off? It stops working for good and cannot be turned back on."))) return;
            run(() => revokeShare({ id }), "Link turned off");
          }}
        >
          Turn off
        </Button>
      </div>
      {url ? <LinkReveal url={url} onDone={() => setUrl(null)} /> : null}
    </div>
  );
}

export function RemoveFromShareButton({ shareId, applicantId, name }: { shareId: string; applicantId: string; name: string }) {
  const { run, pending } = useRun();
  const ask = useAsk();
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={async () => {
        if (!(await ask(`Take ${name} off this link? The client stops seeing them at once.`))) return;
        run(() => removeShareItem({ shareId, applicantId }), "Taken off the link");
      }}
    >
      Take off
    </Button>
  );
}
