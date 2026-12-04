"use client";

import { useEffect, useState } from "react";
import { SelectField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { useAsk } from "@/components/confirm-dialog";
import { useRun } from "@/modules/recruiting/components/use-run";
import { bulkSetStatus, setFolderMembers } from "../actions";
import { POOL_STATUSES, POOL_STATUS_LABELS, type PoolStatus } from "../constants";
import type { FolderCount } from "../queries";
import { addShareItems } from "../share-actions";
import { LinkReveal, NewShareForm } from "./share-forms";

type Action = "" | "status" | "folder_add" | "folder_remove" | "share_new" | "share_add";
type Choice = { id: string; name: string };

/** The checkboxes live in the list (`form={formId}`, name="applicant"); this reads which are ticked and acts on all of them. */
export function PoolBulkBar({ formId, folders, clients = [], shares = [] }: { formId: string; folders: FolderCount[]; clients?: Choice[]; shares?: { id: string; title: string }[] }) {
  const { run, pending } = useRun();
  const ask = useAsk();
  const [selected, setSelected] = useState(0);
  const [action, setAction] = useState<Action>("");
  const [status, setStatus] = useState<PoolStatus>("active_pool");
  const [folderId, setFolderId] = useState(folders[0]?.id ?? "");
  const [shareId, setShareId] = useState(shares[0]?.id ?? "");
  // The people ticked when "Share with a client" was chosen, and the link once it is made (shown once, never stored).
  const [shareIds, setShareIds] = useState<string[]>([]);
  const [madeUrl, setMadeUrl] = useState<string | null>(null);

  const boxes = () => Array.from(document.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][form="${formId}"][name="applicant"]`));
  const checkedIds = () => [...new Set(boxes().filter((b) => b.checked).map((b) => b.value))];

  useEffect(() => {
    const onChange = (e: Event) => {
      const t = e.target as HTMLInputElement | null;
      if (t?.getAttribute("form") === formId) setSelected(checkedIds().length);
    };
    document.addEventListener("change", onChange);
    return () => document.removeEventListener("change", onChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- checkedIds() only reads the page
  }, [formId]);

  function toggleAll() {
    const all = boxes();
    const next = !all.every((b) => b.checked);
    for (const b of all) b.checked = next;
    setSelected(next ? new Set(all.map((b) => b.value)).size : 0);
  }

  const clear = () => {
    for (const b of boxes()) b.checked = false;
    setSelected(0);
  };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const ids = checkedIds();
    if (ids.length === 0 || action === "") return;
    if (action === "share_new") return;
    if (action === "share_add") {
      const share = shares.find((x) => x.id === shareId);
      if (!share) return;
      run<{ added: number; skipped: number }>(() => addShareItems({ shareId, applicantIds: ids }), (d) => `Added ${d?.added ?? 0} to ${share.title}${d?.skipped ? ` (${d.skipped} already on it)` : ""}`, clear);
      return;
    }
    if (action === "status") {
      if (!(await ask(`Set ${ids.length} to ${POOL_STATUS_LABELS[status]}? Each change is kept in their history.`))) return;
      run<{ changed: number }>(() => bulkSetStatus({ applicantIds: ids, status }), (d) => `${d?.changed ?? 0} of ${ids.length} changed.`, clear);
      return;
    }
    const folder = folders.find((f) => f.id === folderId);
    if (!folder) return;
    const adding = action === "folder_add";
    run(() => setFolderMembers({ folderId, add: adding ? ids : [], remove: adding ? [] : ids }), (d) => (adding ? `Added to ${folder.name}${d?.skipped ? ` (${d.skipped} archived, skipped)` : ""}` : `Taken out of ${folder.name}`), clear);
  }

  return (
    <section aria-label="Actions for the selected applicants" className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" size="sm" onClick={toggleAll}>
          Select or clear this page
        </Button>
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {selected === 0 ? "Tick people in the list to act on several at once." : `${selected} selected`}
        </p>
      </div>
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SelectField
          id="pool-bulk-action"
          label="Do this"
          value={action}
          onChange={(e) => {
            const next = e.target.value as Action;
            setAction(next);
            setMadeUrl(null);
            if (next === "share_new") setShareIds(checkedIds());
          }}
        >
          <option value="">Choose an action</option>
          <option value="status">Set the status</option>
          {folders.length ? <option value="folder_add">Add to a folder</option> : null}
          {folders.length ? <option value="folder_remove">Take out of a folder</option> : null}
          <option value="share_new">Share with a client (new link)</option>
          {shares.length ? <option value="share_add">Add to a client link</option> : null}
        </SelectField>
        {action === "status" ? (
          <SelectField id="pool-bulk-status" label="Status" value={status} onChange={(e) => setStatus(e.target.value as PoolStatus)}>
            {POOL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {POOL_STATUS_LABELS[s]}
              </option>
            ))}
          </SelectField>
        ) : null}
        {action === "folder_add" || action === "folder_remove" ? (
          <SelectField id="pool-bulk-folder" label="Folder" value={folderId} onChange={(e) => setFolderId(e.target.value)}>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </SelectField>
        ) : null}
        {action === "share_add" ? (
          <SelectField id="pool-bulk-share" label="Client link" value={shareId} onChange={(e) => setShareId(e.target.value)}>
            {shares.map((x) => (
              <option key={x.id} value={x.id}>
                {x.title}
              </option>
            ))}
          </SelectField>
        ) : null}
        <div className={action === "share_new" ? "hidden" : "flex items-end"}>
          <Button type="submit" disabled={pending || selected === 0 || action === ""}>
            Apply to selected
          </Button>
        </div>
      </form>
      {action === "share_new" ? (
        madeUrl ? (
          <LinkReveal url={madeUrl} onDone={() => setAction("")} />
        ) : (
          <div className="space-y-3 border-t pt-3">
            <p className="text-sm text-muted-foreground">
              {shareIds.length === 0 ? "Tick people in the list first, then choose this again." : `A new link for the ${shareIds.length === 1 ? "person" : `${shareIds.length} people`} ticked. Everyone needs valid consent.`}
            </p>
            <NewShareForm
              applicantIds={shareIds}
              clients={clients}
              onMade={(url) => {
                setMadeUrl(url);
                clear();
              }}
            />
          </div>
        )
      ) : null}
    </section>
  );
}
