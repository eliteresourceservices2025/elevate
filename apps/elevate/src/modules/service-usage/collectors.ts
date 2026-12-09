import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { fetchTurnUsage } from "@/modules/calls/cloudflare-usage";
import { resolveEmailProvider } from "@/modules/notifications/smtp-config";
import { monthKey } from "./status";

// Measures the figures ELEVATE can read itself or from a vendor's read-only API. Every collector returns a reading or a plain reason; none
// throws, none logs a key or a response body, and a slow vendor never holds the page for more than a few seconds.

export type Reading =
  | { state: "ok"; value: number; origin?: "api" | "counted" }
  | { state: "off"; reason: string }
  | { state: "error"; reason: string };

const MB = 1024 * 1024;
const TIMEOUT_MS = 6_000;

const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0));

async function safe(read: () => Promise<Reading>): Promise<Reading> {
  try {
    return await read();
  } catch {
    return { state: "error", reason: "Could not read it just now." };
  }
}

/**
 * Emails ELEVATE sent through a provider, counted by the sender itself (queue mail, invitations, applicant and e-sign mail, incident alerts).
 * Daily rows, so "today" and "this month" both come from the same counts. Email Supabase sends for sign-in is not counted.
 */
export function readEmailCount(
  provider: "resend" | "brevo",
  span: "day" | "month",
  now = new Date(),
): Promise<Reading> {
  return safe(async () => {
    const today = now.toISOString().slice(0, 10);
    const from = span === "day" ? today : monthKey(now);
    const rows = (await db.execute(
      sql`select coalesce(sum(count), 0)::int as n from ops.service_usage_counters where service = ${provider} and metric = 'emails_sent' and period >= ${from}::date and period <= ${today}::date`,
    )) as unknown as { n: number }[];
    const n = num(rows[0]?.n);
    if (n === 0 && resolveEmailProvider(process.env) !== provider)
      return {
        state: "off",
        reason: `${provider === "resend" ? "Resend" : "Brevo"} is not the email provider right now.`,
      };
    return { state: "ok", value: n };
  });
}

/** Job runs ELEVATE recorded this month (added to as each scheduled job checks in). */
export function readJobRuns(now = new Date()): Promise<Reading> {
  return safe(async () => {
    const rows = (await db.execute(
      sql`select coalesce(sum(count), 0)::int as n from ops.service_usage_counters where service = 'inngest' and metric = 'runs' and period = ${monthKey(now)}::date`,
    )) as unknown as { n: number }[];
    return { state: "ok", value: num(rows[0]?.n) };
  });
}

export function readDatabaseSizeMb(): Promise<Reading> {
  return safe(async () => {
    const rows = (await db.execute(
      sql`select pg_database_size(current_database())::bigint as bytes`,
    )) as unknown as { bytes: string | number }[];
    return { state: "ok", value: Math.round((num(rows[0]?.bytes) / MB) * 10) / 10 };
  });
}

/** Total size of every stored file, from Supabase Storage's own table. */
export function readStorageSizeMb(): Promise<Reading> {
  return safe(async () => {
    const rows = (await db.execute(
      sql`select coalesce(sum((metadata->>'size')::bigint), 0)::bigint as bytes from storage.objects`,
    )) as unknown as { bytes: string | number }[];
    return { state: "ok", value: Math.round((num(rows[0]?.bytes) / MB) * 10) / 10 };
  });
}

/** Our estimate of call media this month, in GB (the same figure the Calls settings page shows). */
export function readCallMediaGb(now = new Date()): Promise<Reading> {
  return safe(async () => {
    // Cloudflare's own month-to-date traffic when the Calls analytics token is set (the same reading the Calls page uses); otherwise our estimate.
    const real = await fetchTurnUsage(now);
    if (real.state === "ok") return { state: "ok", value: real.egressGb, origin: "api" };
    const rows = (await db.execute(
      sql`select coalesce(sum(u.estimated_gb), 0) as gb from chat.call_usage u join chat.calls c on c.id = u.call_id where c.started_at >= ${monthKey(now)}::timestamp at time zone 'utc'`,
    )) as unknown as { gb: string | number }[];
    return { state: "ok", value: Math.round(num(rows[0]?.gb) * 100) / 100 };
  });
}

/**
 * Upstash's own count of commands this month. Needs a read-only management key: UPSTASH_EMAIL, UPSTASH_API_KEY and UPSTASH_DATABASE_ID
 * (the database's id from the Upstash console, not the REST URL). Without them the page asks for a typed figure instead.
 */
export function readUpstashCommands(): Promise<Reading> {
  const email = process.env.UPSTASH_EMAIL;
  const apiKey = process.env.UPSTASH_API_KEY;
  const id = process.env.UPSTASH_DATABASE_ID;
  if (!email || !apiKey || !id || !/^[A-Za-z0-9_-]{8,64}$/.test(id))
    return Promise.resolve({
      state: "off",
      reason:
        "Not connected: set UPSTASH_EMAIL, UPSTASH_API_KEY and UPSTASH_DATABASE_ID on the server to read it live.",
    });
  return safe(async () => {
    const response = await fetch(`https://api.upstash.com/v2/redis/stats/${id}`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${email}:${apiKey}`).toString("base64")}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok)
      return {
        state: "error",
        reason:
          response.status === 401 || response.status === 403
            ? "Upstash refused the key."
            : `Upstash answered ${response.status}.`,
      };
    const json = (await response.json()) as {
      total_monthly_requests?: unknown;
      total_monthly_read_requests?: unknown;
      total_monthly_write_requests?: unknown;
    };
    const total =
      typeof json.total_monthly_requests === "number"
        ? json.total_monthly_requests
        : num(json.total_monthly_read_requests) + num(json.total_monthly_write_requests);
    return Number.isFinite(total) && total >= 0
      ? { state: "ok", value: total }
      : { state: "error", reason: "Upstash's answer was not in the shape we expected." };
  });
}

/** Adds to a counter (a month's job runs, or a day's emails). Never throws: a failed count must not break the job or the send being counted. */
export async function bumpCounter(
  service: string,
  metric: string,
  opts: { by?: number; period?: string } = {},
  now = new Date(),
): Promise<void> {
  const by = opts.by ?? 1;
  const period = opts.period ?? monthKey(now);
  try {
    await db.execute(
      sql`insert into ops.service_usage_counters (service, metric, period, count) values (${service}, ${metric}, ${period}::date, ${by}) on conflict (service, metric, period) do update set count = ops.service_usage_counters.count + ${by}`,
    );
  } catch {
    // A failed count is dropped: it must never fail the send or the job it is counting.
  }
}

/** One successful send: the recipient, plus a blind copy when there is one (providers count each recipient). */
export function countEmailSent(
  provider: "resend" | "brevo",
  recipients: number,
  now = new Date(),
): Promise<void> {
  return bumpCounter(
    provider,
    "emails_sent",
    { by: recipients, period: now.toISOString().slice(0, 10) },
    now,
  );
}

/** People with a linked Jibble account who are still active: the seats the Jibble plan is used for. */
export function readJibbleSeats(): Promise<Reading> {
  return safe(async () => {
    const rows = (await db.execute(
      sql`select count(*)::int as n from time.jibble_people p join core.employees e on e.id = p.employee_id where e.archived_at is null`,
    )) as unknown as { n: number }[];
    return { state: "ok", value: num(rows[0]?.n) };
  });
}

/** GIF searches that went out to the provider this month (answers kept in memory are not counted: the provider never saw them). */
export function readGifSearches(now = new Date()): Promise<Reading> {
  return safe(async () => {
    const rows = (await db.execute(
      sql`select coalesce(count, 0)::int as n from ops.service_usage_counters where service = 'gifs' and metric = 'requests' and period = ${monthKey(now)}::date`,
    )) as unknown as { n: number }[];
    return { state: "ok", value: num(rows[0]?.n) };
  });
}

/** One GIF search sent to the provider. Never throws. */
export function countGifSearch(now = new Date()): Promise<void> {
  return bumpCounter("gifs", "requests", {}, now);
}

/**
 * Errors Sentry accepted this month, from its organization stats summary (needs an auth token with org:read and the organization slug).
 * Without them the page asks for a typed figure.
 */
export function readSentryErrors(now = new Date()): Promise<Reading> {
  const token = process.env.SENTRY_AUTH_TOKEN;
  const org = process.env.SENTRY_ORG_SLUG;
  if (!token || !org || !/^[A-Za-z0-9_-]{1,64}$/.test(org)) return Promise.resolve({ state: "off", reason: "Not connected: set SENTRY_AUTH_TOKEN and SENTRY_ORG_SLUG on the server to read it live." });
  return safe(async () => {
    const params = new URLSearchParams({ field: "sum(quantity)", category: "error", start: monthKey(now) + "T00:00:00Z", end: now.toISOString() });
    const response = await fetch(`https://sentry.io/api/0/organizations/${org}/stats-summary/?${params}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) return { state: "error", reason: response.status === 401 || response.status === 403 ? "Sentry refused the token (it needs the org:read scope)." : `Sentry answered ${response.status}.` };
    const json = (await response.json()) as { projects?: { stats?: { outcomes?: Record<string, unknown>; totals?: Record<string, unknown> }[] }[] };
    if (!Array.isArray(json.projects)) return { state: "error", reason: "Sentry's answer was not in the shape we expected." };
    // Only accepted events count against the quota; fall back to the row total when Sentry gives no outcome breakdown.
    const counted = (st: { outcomes?: Record<string, unknown>; totals?: Record<string, unknown> }) => num(st.outcomes && "accepted" in st.outcomes ? st.outcomes.accepted : st.totals?.["sum(quantity)"]);
    const total = json.projects.reduce((sum, p) => sum + (p.stats ?? []).reduce((s, st) => s + counted(st), 0), 0);
    return Number.isFinite(total) && total >= 0 ? { state: "ok", value: total } : { state: "error", reason: "Sentry's answer was not in the shape we expected." };
  });
}

/**
 * Emails Brevo itself reports sending (its aggregated SMTP report: counts Supabase's sign-in mail and anything else on the account, not
 * only ELEVATE's own sends). Needs a Brevo API key (BREVO_API_KEY, read-only use). With no key, or if Brevo does not answer, it falls back
 * to the sends ELEVATE counted itself.
 */
export async function readBrevoEmails(span: "day" | "month", now = new Date()): Promise<Reading> {
  const key = process.env.BREVO_API_KEY;
  if (key) {
    const live = await safe(async () => {
      const today = now.toISOString().slice(0, 10);
      const from = span === "day" ? today : monthKey(now);
      const response = await fetch(`https://api.brevo.com/v3/smtp/statistics/aggregatedReport?${new URLSearchParams({ startDate: from, endDate: today })}`, {
        headers: { "api-key": key, Accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: "error",
        cache: "no-store",
      });
      if (!response.ok) return { state: "error", reason: "Brevo did not accept the key or did not answer." };
      const requests = ((await response.json()) as { requests?: unknown }).requests;
      return typeof requests === "number" && Number.isFinite(requests) && requests >= 0 ? { state: "ok", value: requests, origin: "api" } : { state: "error", reason: "Brevo's answer was not in the shape we expected." };
    });
    if (live.state === "ok") return live;
  }
  return readEmailCount("brevo", span, now);
}
