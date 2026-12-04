"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useAsk } from "@/components/confirm-dialog";
import { FormDialog, useFormDialog } from "@/components/form-dialog";
import { SelectField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { useRun } from "@/modules/recruiting/components/use-run";
import { archiveProspect, linkProspectClient } from "../actions";
import type { PickOption } from "../queries";

export function ArchiveProspectButton({ prospectId, businessName }: { prospectId: string; businessName: string }) {
  const { run, pending } = useRun();
  const router = useRouter();
  const ask = useAsk();
  return (
    <Button
      variant="ghost"
      disabled={pending}
      onClick={async () => {
        if (!(await ask(`Archive ${businessName}? The client and its deals leave the pipeline; their history is kept.`, { confirmLabel: "Archive client" }))) return;
        run(() => archiveProspect({ prospectId }), "Client archived.", () => router.push("/client-pipeline"));
      }}
    >
      Archive
    </Button>
  );
}

function LinkForm({ prospectId, current, clients }: { prospectId: string; current: string | null; clients: PickOption[] }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [clientId, setClientId] = useState(current ?? "");
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => linkProspectClient({ prospectId, clientId }), clientId ? "Client linked." : "Link removed.", () => void dialog?.close(true));
      }}
    >
      <SelectField id="lc-client" label="Client in People" value={clientId} onChange={(e) => setClientId(e.target.value)}>
        <option value="">Not linked</option>
        {clients.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </SelectField>
      <p className="text-xs text-muted-foreground">A new client is created from the Placed step. Linking never changes the client in People.</p>
      <Button type="submit" disabled={pending}>
        Save link
      </Button>
    </form>
  );
}

export function LinkClientDialog({ prospectId, current, clients }: { prospectId: string; current: string | null; clients: PickOption[] }) {
  return (
    <FormDialog label={current ? "Change link" : "Link to People"} variant="outline" triggerSize="sm" title="Link to a client in People">
      <LinkForm prospectId={prospectId} current={current} clients={clients} />
    </FormDialog>
  );
}
