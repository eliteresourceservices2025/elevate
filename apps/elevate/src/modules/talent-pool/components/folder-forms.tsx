"use client";

import { useFormDialog } from "@/components/form-dialog";
import { SelectField, TextField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { useAsk } from "@/components/confirm-dialog";
import { useRun } from "@/modules/recruiting/components/use-run";
import { archiveFolder, saveFolder } from "../actions";
import type { ClientChoice } from "../queries";

/** Name a folder (a client's name or a role such as "Medical VA"), and optionally link it to a client. */
export function FolderForm({ clients, initial }: { clients: ClientChoice[]; initial?: { id: string; name: string; clientId: string | null } }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const p = initial ? `folder-${initial.id}` : "folder-new";

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    run(() => saveFolder({ id: initial?.id, name: String(f.get("name") ?? ""), clientId: String(f.get("clientId") ?? "") }), initial ? "Folder saved" : "Folder added", () => void dialog?.close(true));
  }

  return (
    <form onSubmit={submit} onChange={() => dialog?.setDirty(true)} className="space-y-4">
      <TextField id={`${p}-name`} name="name" label="Folder name" required maxLength={60} defaultValue={initial?.name ?? ""} placeholder="Medical VA" />
      <SelectField id={`${p}-client`} name="clientId" label="Client (optional)" defaultValue={initial?.clientId ?? ""}>
        <option value="">Not for one client</option>
        {clients.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </SelectField>
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {initial ? "Save folder" : "Add folder"}
        </Button>
      </div>
    </form>
  );
}

export function ArchiveFolderButton({ id, name }: { id: string; name: string }) {
  const { run, pending } = useRun();
  const ask = useAsk();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={pending}
      onClick={async () => {
        if (!(await ask(`Archive the folder "${name}"? The people in it stay in the pool.`))) return;
        run(() => archiveFolder({ id }), "Folder archived");
      }}
    >
      Archive folder
    </Button>
  );
}
