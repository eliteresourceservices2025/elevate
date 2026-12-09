"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "@/components/feedback-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatInZone } from "@/lib/time";
import { saveManualUsage, saveServiceLimit } from "../actions";
import { formatAmount } from "../status";
import type { MetricView, ServiceUsageView, ServiceView } from "../service";

const LEVEL_LABEL = { ok: "Fine", watch: "Getting full", over: "Over the plan limit", unknown: "No figure yet" } as const;
const barClass = (level: "ok" | "watch" | "over") => (level === "over" ? "bg-destructive" : level === "watch" ? "bg-warning" : "bg-primary");
const BADGE = { ok: "bg-success-surface text-success", watch: "bg-warning-surface text-warning", over: "bg-destructive-surface text-destructive", unknown: "bg-muted text-muted-foreground" } as const;

const monthLabel = (period: string) => new Date(`${period}T00:00:00Z`).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

/** Settings > Service usage: every outside service's month against its free plan, for Super Admins to maintain and executives to read. */
export function ServiceUsagePanel({ view, timeZone }: { view: ServiceUsageView; timeZone: string }) {
  const attention = view.services.filter((s) => s.level === "watch" || s.level === "over");
  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Summary for the executives" className="flex flex-col gap-3 rounded-xl border bg-card p-4" data-testid="usage-summary">
        <h2 className="font-heading text-lg font-semibold">Summary</h2>
        {attention.length === 0 ? (
          <p className="text-sm">Every service we can measure is under its warning level this month. Figures marked &quot;typed&quot; are only as fresh as the date beside them.</p>
        ) : (
          <>
            <p className="text-sm">
              {attention.length} of {view.services.length} services are close to, or past, their plan limit this month. These are the ones to raise with the executives:
            </p>
            <ul className="flex flex-col gap-2 text-sm">
              {attention.map((s) => (
                <li key={s.key} className="rounded-lg border p-3">
                  <p className="font-medium">
                    {s.name} <span className="font-normal text-muted-foreground">({s.plan})</span>
                  </p>
                  <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                    {s.metrics
                      .filter((m) => m.status && m.status.level !== "ok")
                      .map((m) => (
                        <li key={m.key}>
                          {m.label}: {formatAmount(m.value ?? 0, m.unit)} of {formatAmount(m.limit, m.unit)} ({m.status?.percent}%)
                          {m.status?.projectedOver && m.status.projected !== null ? `, heading for about ${formatAmount(m.status.projected, m.unit)} by month end` : ""}
                        </li>
                      ))}
                  </ul>
                  <p className="mt-1">{s.upgrade}</p>
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="text-xs text-muted-foreground">
          Plan limits are the vendorsFree-plan limits are the vendors&apos; published numbersapos; published numbers and change without notice, so each service shows when we last compared them. Nothing here limits or switches anything off: it only measures and warns.
        </p>
      </section>

      {view.services.map((s) => (
        <ServiceCard key={s.key} service={s} canManage={view.canManage} timeZone={timeZone} />
      ))}
    </div>
  );
}

function ServiceCard({ service, canManage, timeZone }: { service: ServiceView; canManage: boolean; timeZone: string }) {
  return (
    <section aria-label={service.name} className="flex flex-col gap-3 rounded-xl border bg-card p-4" data-testid={`usage-${service.key}`}>
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-heading text-lg font-semibold">{service.name}</h2>
          <p className="text-sm text-muted-foreground">{service.purpose}</p>
        </div>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${BADGE[service.level]}`}>{LEVEL_LABEL[service.level]}</span>
      </div>
      <p className="text-xs text-muted-foreground">
        Plan we assume: {service.plan}. Limits last compared with the vendor on {service.checked}.{" "}
        <a href={service.link} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
          Vendor pricing
        </a>
      </p>
      <ul className="flex flex-col divide-y">
        {service.metrics.map((m) => (
          <MetricRow key={m.key} metric={m} canManage={canManage} timeZone={timeZone} />
        ))}
      </ul>
    </section>
  );
}

function MetricRow({ metric: m, canManage, timeZone }: { metric: MetricView; canManage: boolean; timeZone: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [typed, setTyped] = useState(m.value !== null && m.origin === "manual" ? String(m.value) : "");
  const [limit, setLimit] = useState(String(m.limit));
  const [warn, setWarn] = useState(String(m.warnPercent));
  const level = m.status?.level ?? "ok";
  const percent = Math.min(100, m.status?.percent ?? 0);
  const typedNumber = Number(typed);
  const limitNumber = Number(limit);
  const warnNumber = Number(warn);
  const limitOk = limit.trim() !== "" && Number.isFinite(limitNumber) && limitNumber > 0 && Number.isInteger(warnNumber) && warnNumber >= 10 && warnNumber <= 100;
  const typedOk = typed.trim() !== "" && Number.isFinite(typedNumber) && typedNumber >= 0;
  const canType = canManage && m.period !== "day";

  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-sm font-medium">{m.label}</h3>
        {m.value !== null ? (
          <p className="text-sm">
            <strong>{formatAmount(m.value, m.unit)}</strong> of {formatAmount(m.limit, m.unit)}
            <span className="text-muted-foreground"> ({m.status?.percent}%)</span>
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{m.reason ?? "No figure yet."} Limit: {formatAmount(m.limit, m.unit)}.</p>
        )}
      </div>
      {m.value !== null ? (
        <div role="progressbar" aria-label={`${m.label}: ${m.status?.percent}% of the plan limit`} aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100} className="h-2.5 w-full overflow-clip rounded-full bg-muted">
          <div className={`h-full ${barClass(level)}`} style={{ width: `${percent}%` }} />
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {m.origin === "manual" && m.typedAt
          ? `Typed${m.typedBy ? ` by ${m.typedBy}` : ""} on ${formatInZone(m.typedAt, timeZone, "MMM d, h:mm a")}.`
          : m.origin === "api"
            ? "Read live from the vendor."
            : m.origin === "counted"
              ? "Counted by ELEVATE."
              : null}{" "}
        {m.status?.projected !== null && m.status?.projected !== undefined ? `At this pace the month ends near ${formatAmount(m.status.projected, m.unit)}. ` : ""}
        {m.note}
      </p>
      {m.history.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          Earlier months: {m.history.map((h) => `${monthLabel(h.period)} ${formatAmount(h.value, m.unit)}`).join(" · ")}
        </p>
      ) : null}

      {canManage ? (
        <details className="text-sm">
          <summary className="w-fit cursor-pointer text-primary underline-offset-2 hover:underline">Edit</summary>
          <div className="mt-2 flex flex-col gap-3 rounded-lg border bg-background p-3">
            {canType ? (
              <form
                className="flex flex-wrap items-end gap-2"
                aria-label={`Type ${m.label}`}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!typedOk) return;
                  startTransition(async () => {
                    const result = await saveManualUsage({ service: m.service, metric: m.key, value: typedNumber });
                    if (!result.ok) return void toast.error(result.error);
                    toast.success("Saved.");
                    router.refresh();
                  });
                }}
              >
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={`typed-${m.service}-${m.key}`} className="text-xs font-medium">
                    This month&apos;s figure from the vendor&apos;s dashboard ({m.unit})
                  </label>
                  <Input id={`typed-${m.service}-${m.key}`} type="number" inputMode="decimal" min={0} step="any" className="w-44" value={typed} onChange={(e) => setTyped(e.target.value)} aria-invalid={typed !== "" && !typedOk} />
                </div>
                <Button type="submit" size="sm" disabled={!typedOk || pending}>
                  Save figure
                </Button>
              </form>
            ) : null}
            <form
              className="flex flex-wrap items-end gap-2"
              aria-label={`Limit for ${m.label}`}
              onSubmit={(e) => {
                e.preventDefault();
                if (!limitOk) return;
                startTransition(async () => {
                  const result = await saveServiceLimit({ service: m.service, metric: m.key, limitValue: limitNumber, warnPercent: warnNumber });
                  if (!result.ok) return void toast.error(result.error);
                  toast.success("Saved.");
                  router.refresh();
                });
              }}
            >
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`limit-${m.service}-${m.key}`} className="text-xs font-medium">
                  Plan limit ({m.unit})
                </label>
                <Input id={`limit-${m.service}-${m.key}`} type="number" inputMode="decimal" min={0.01} step="any" className="w-44" value={limit} onChange={(e) => setLimit(e.target.value)} aria-invalid={!limitOk} />
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`warn-${m.service}-${m.key}`} className="text-xs font-medium">
                  Warn at (% of limit)
                </label>
                <Input id={`warn-${m.service}-${m.key}`} type="number" inputMode="numeric" min={10} max={100} className="w-28" value={warn} onChange={(e) => setWarn(e.target.value)} aria-invalid={!limitOk} />
              </div>
              <Button type="submit" size="sm" variant="outline" disabled={!limitOk || pending}>
                Save limit
              </Button>
              <p className="basis-full text-xs text-muted-foreground">The vendor&apos;s default is {formatAmount(m.defaultLimit, m.unit)}. Change it if the vendor changed its plan.</p>
            </form>
          </div>
        </details>
      ) : null}
    </li>
  );
}

export function UsageNotice() {
  return (
    <Alert variant="info">
      <AlertDescription>Only counts and sizes appear here, never anything stored inside these services.</AlertDescription>
    </Alert>
  );
}
