import "server-only";
import { sql } from "drizzle-orm";
import { authorize, can } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { writeAudit } from "@/modules/audit/write";
import { peopleByUserId } from "@/modules/messages/queries";
import { SERVICES, type MetricDef, type UsagePeriod, type UsageSource } from "./catalog";
import { readCallMediaGb, readDatabaseSizeMb, readGifSearches, readJibbleSeats, readSentryErrors, readBrevoEmails, readEmailCount, readJobRuns, readStorageSizeMb, readUpstashCommands, type Reading } from "./collectors";
import { monthKey, usageStatus, type UsageStatus } from "./status";

// The page's data: every service's figures, limits, warnings and recent months. Read by Super Admins and executives (usage.view); only a Super
// Admin changes a limit or types in a vendor's figure (usage.manage). Counts and sizes only, nothing from inside any service.

const DEFAULT_WARN = 80;

export type MetricView = {
  service: string;
  key: string;
  label: string;
  unit: string;
  period: UsagePeriod;
  source: UsageSource;
  note: string;
  limit: number;
  defaultLimit: number;
  warnPercent: number;
  /** The figure the page uses, or null when there is none yet (not measurable, or nobody has typed one). */
  value: number | null;
  /** Where the figure above came from. "manual" shows who typed it and when. */
  origin: "counted" | "api" | "manual" | null;
  typedBy: string | null;
  typedAt: string | null;
  /** Why there is no measured figure (shown in grey), when there is none. */
  reason: string | null;
  status: UsageStatus | null;
  /** The last months' figures, newest first. */
  history: { period: string; value: number }[];
};

export type ServiceView = { key: string; name: string; purpose: string; plan: string; upgrade: string; link: string; checked: string; level: "ok" | "watch" | "over" | "unknown"; metrics: MetricView[] };

export type ServiceUsageView = { asOf: string; month: string; canManage: boolean; services: ServiceView[] };

type Entry = { service: string; metric: string; period: string; kind: "manual" | "snapshot"; value: string; entered_by: string | null; entered_at: Date | string };
type LimitRow = { service: string; metric: string; limit_value: string; warn_percent: number };

function read(service: string, metric: MetricDef, now: Date): Promise<Reading> | null {
  const id = `${service}.${metric.key}`;
  switch (id) {
    case "upstash.commands":
      return readUpstashCommands();
    case "inngest.runs":
      return readJobRuns(now);
    case "resend.emails_day":
      return readEmailCount("resend", "day", now);
    case "resend.emails_month":
      return readEmailCount("resend", "month", now);
    case "brevo.emails_day":
      return readBrevoEmails("day", now);
    case "brevo.emails_month":
      return readBrevoEmails("month", now);
    case "supabase.db_size":
      return readDatabaseSizeMb();
    case "supabase.storage_size":
      return readStorageSizeMb();
    case "cloudflare.media_gb":
      return readCallMediaGb(now);
    case "sentry.errors":
      return readSentryErrors(now);
    case "jibble.people":
      return readJibbleSeats();
    case "gifs.requests":
      return readGifSearches(now);
    default:
      return null;
  }
}

export async function getServiceUsageView(now = new Date()): Promise<ServiceUsageView> {
  const actor = await requireUser();
  await authorize(actor, "usage.view");
  const canManage = can(actor, "usage.manage");
  const month = monthKey(now);
  const limits = (await db.execute(sql`select service, metric, limit_value, warn_percent from ops.service_limits`)) as unknown as LimitRow[];
  const entries = (await db.execute(
    sql`select service, metric, period::text as period, kind, value, entered_by, entered_at from ops.service_usage_entries where period >= (${month}::date - interval '6 months')`,
  )) as unknown as Entry[];
  const names = await peopleByUserId([...new Set(entries.map((e) => e.entered_by).filter((id): id is string => !!id))]);

  const readings = new Map<string, Reading>();
  await Promise.all(
    SERVICES.flatMap((s) =>
      s.metrics.map(async (m) => {
        const pending = read(s.key, m, now);
        if (pending) readings.set(`${s.key}.${m.key}`, await pending);
      }),
    ),
  );

  const services: ServiceView[] = SERVICES.map((s) => {
    const metrics: MetricView[] = s.metrics.map((m) => {
      const id = `${s.key}.${m.key}`;
      const limitRow = limits.find((l) => l.service === s.key && l.metric === m.key);
      const limit = limitRow ? Number(limitRow.limit_value) : m.defaultLimit;
      const warnPercent = limitRow?.warn_percent ?? DEFAULT_WARN;
      const reading = readings.get(id);
      const typed = entries.find((e) => e.service === s.key && e.metric === m.key && e.period === month && e.kind === "manual");
      let value: number | null = null;
      let origin: MetricView["origin"] = null;
      let reason: string | null = null;
      // A typed figure can go stale during the month, so a measured figure that has grown past it wins; typed only stands while it is the larger.
      if (typed && m.period !== "day" && !(reading?.state === "ok" && reading.value > Number(typed.value))) {
        value = Number(typed.value);
        origin = "manual";
      } else if (reading?.state === "ok") {
        value = reading.value;
        origin = reading.origin ?? (m.source === "api" ? "api" : "counted");
      } else {
        reason = reading ? reading.reason : m.source === "manual" ? "Nobody has typed this month's figure yet." : null;
      }
      const history = entries
        .filter((e) => e.service === s.key && e.metric === m.key && e.period !== month)
        .reduce<Map<string, number>>((acc, e) => acc.set(e.period, Math.max(acc.get(e.period) ?? 0, Number(e.value))), new Map());
      return {
        service: s.key,
        key: m.key,
        label: m.label,
        unit: m.unit,
        period: m.period,
        source: m.source,
        note: m.note,
        limit,
        defaultLimit: m.defaultLimit,
        warnPercent,
        value,
        origin,
        typedBy: origin === "manual" && typed?.entered_by ? (names.get(typed.entered_by)?.name ?? null) : null,
        typedAt: origin === "manual" && typed ? new Date(typed.entered_at).toISOString() : null,
        reason,
        status: value === null ? null : usageStatus({ value, limit, warnPercent, period: m.period, now }),
        history: [...history.entries()]
          .map(([period, v]) => ({ period, value: v }))
          .sort((a, b) => b.period.localeCompare(a.period))
          .slice(0, 6),
      };
    });
    const levels = metrics.map((m) => m.status?.level);
    const level: ServiceView["level"] = levels.includes("over") ? "over" : levels.includes("watch") ? "watch" : levels.includes("ok") ? "ok" : "unknown";
    return { key: s.key, name: s.name, purpose: s.purpose, plan: s.plan, upgrade: s.upgrade, link: s.link, checked: s.checked, level, metrics };
  });

  // Keep the highest measured figure of the month so past months stay readable. A failure here never breaks the page.
  await Promise.all(
    services.flatMap((s) =>
      s.metrics
        .filter((m) => m.value !== null && m.origin !== "manual" && m.period !== "day")
        .map((m) =>
          db
            .execute(
              sql`insert into ops.service_usage_entries (service, metric, period, kind, value) values (${m.service}, ${m.key}, ${month}::date, 'snapshot', ${m.value})
                on conflict (service, metric, period, kind) do update set value = greatest(ops.service_usage_entries.value, excluded.value), entered_at = now()`,
            )
            .catch(() => undefined),
        ),
    ),
  );

  return { asOf: now.toISOString(), month, canManage, services };
}

/** The acting user has already been authorized for usage.manage by the action. */
export async function saveLimit(actor: { id: string; email: string }, input: { service: string; metric: string; limitValue: number; warnPercent: number }): Promise<void> {
  await db.transaction(async (tx) => {
    const before = (await tx.execute(sql`select limit_value, warn_percent from ops.service_limits where service = ${input.service} and metric = ${input.metric} for update`)) as unknown as { limit_value: string; warn_percent: number }[];
    await tx.execute(
      sql`insert into ops.service_limits (service, metric, limit_value, warn_percent, updated_by) values (${input.service}, ${input.metric}, ${input.limitValue}, ${input.warnPercent}, ${actor.id})
        on conflict (service, metric) do update set limit_value = excluded.limit_value, warn_percent = excluded.warn_percent, updated_by = excluded.updated_by, updated_at = now()`,
    );
    await writeAudit(
      {
        actor,
        action: "usage.limit",
        targetType: "service_usage",
        targetId: `${input.service}.${input.metric}`,
        before: before[0] ? { limit: Number(before[0].limit_value), warnPercent: before[0].warn_percent } : undefined,
        after: { limit: input.limitValue, warnPercent: input.warnPercent },
      },
      tx,
    );
  });
}

export async function saveManualUsage(actor: { id: string; email: string }, input: { service: string; metric: string; value: number }, now = new Date()): Promise<void> {
  const period = monthKey(now);
  await db.transaction(async (tx) => {
    const before = (await tx.execute(sql`select value from ops.service_usage_entries where service = ${input.service} and metric = ${input.metric} and period = ${period}::date and kind = 'manual' for update`)) as unknown as { value: string }[];
    await tx.execute(
      sql`insert into ops.service_usage_entries (service, metric, period, kind, value, entered_by) values (${input.service}, ${input.metric}, ${period}::date, 'manual', ${input.value}, ${actor.id})
        on conflict (service, metric, period, kind) do update set value = excluded.value, entered_by = excluded.entered_by, entered_at = now()`,
    );
    await writeAudit(
      { actor, action: "usage.manual", targetType: "service_usage", targetId: `${input.service}.${input.metric}`, before: before[0] ? { value: Number(before[0].value) } : undefined, after: { value: input.value, period } },
      tx,
    );
  });
}
