"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "@/components/feedback-dialog";
import { TextField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { PRIORITIES, PRIORITY_LABELS, type Priority } from "../rules";
import { setSupportAgent, setSupportTargets } from "../settings-actions";
import type { SupportSettingsView } from "../settings-queries";

function useRun() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const run = (work: () => Promise<{ ok: boolean; error?: string }>, done: string, after?: () => void) =>
    startTransition(async () => {
      try {
        const result = await work();
        if (!result.ok) return void toast.error(result.error ?? "Something went wrong. Try again.");
        toast.success(done);
        after?.();
        router.refresh();
      } catch {
        toast.error("No connection. Try again.");
      }
    });
  return { pending, run };
}

export function TargetsForm({ targets }: { targets: SupportSettingsView["targets"] }) {
  const { pending, run } = useRun();
  const [v, setV] = useState<Record<Priority, string>>({ low: String(targets.low), normal: String(targets.normal), high: String(targets.high), urgent: String(targets.urgent) });
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => setSupportTargets({ low: Number(v.low), normal: Number(v.normal), high: Number(v.high), urgent: Number(v.urgent) }), "Reply targets saved.");
      }}
    >
      <div className="grid gap-3 sm:grid-cols-4">
        {[...PRIORITIES].reverse().map((p) => (
          <TextField key={p} id={`target-${p}`} label={`${PRIORITY_LABELS[p]} (hours)`} type="number" min={1} max={720} value={v[p]} onChange={(e) => setV((s) => ({ ...s, [p]: e.target.value }))} required />
        ))}
      </div>
      <p className="text-xs text-muted-foreground">Hours on the clock, including nights and weekends. Tickets already sent keep their time.</p>
      <Button type="submit" disabled={pending}>
        Save targets
      </Button>
    </form>
  );
}

export function AgentsPanel({ agents, canDesignate }: { agents: SupportSettingsView["agents"]; canDesignate: boolean }) {
  const { pending, run } = useRun();
  const [email, setEmail] = useState("");
  return (
    <div className="space-y-3">
      {agents.length === 0 ? <p className="text-sm text-muted-foreground">No support agents yet. HR and Super Admins can always work the desk.</p> : null}
      <ul className="divide-y rounded-xl border empty:hidden">
        {agents.map((a) => (
          <li key={a.userId} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
            <span>
              <span className="font-medium">{a.name}</span> <span className="text-muted-foreground">{a.email}</span>
            </span>
            {canDesignate ? (
              <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => setSupportAgent({ email: a.email, enabled: false }), "Removed.")}>
                Remove
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {canDesignate ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => setSupportAgent({ email, enabled: true }), "Added.", () => setEmail(""));
          }}
        >
          <TextField id="agent-email" label="Add by sign-in email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <Button type="submit" disabled={pending}>
            Add support agent
          </Button>
        </form>
      ) : (
        <p className="text-xs text-muted-foreground">Only a Super Admin can add or remove support agents.</p>
      )}
    </div>
  );
}
