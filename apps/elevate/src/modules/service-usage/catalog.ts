// Every outside service ELEVATE depends on, the free-plan limits we watch, and where each figure comes from. Plain data, no secrets.
//
// Limits here are DEFAULTS written from the vendors' public pricing pages. Vendors change free plans without telling us, so a Super Admin can
// edit any limit on the page and the page shows when the vendor's numbers were last checked. A limit is never enforced by ELEVATE: this page
// only measures and warns.
//
// Where the number comes from:
//  - "counted":  ELEVATE counts it itself (our email queue, our job runs, our database size, our calls).
//  - "api":      read live from the vendor with a read-only key, when the key is set on the server; otherwise it falls back to "manual".
//  - "manual":   a Super Admin types the figure from the vendor's dashboard; the page shows who typed it and when.

export type UsageSource = "counted" | "api" | "manual";
export type UsagePeriod = "month" | "day" | "now";

export type MetricDef = {
  key: string;
  label: string;
  unit: string;
  /** "month" resets on the 1st (UTC); "day" resets each UTC day; "now" is a level (like storage size) that does not reset. */
  period: UsagePeriod;
  defaultLimit: number;
  source: UsageSource;
  /** Short note about how this figure is measured and what it misses. */
  note: string;
};

export type ServiceDef = {
  key: string;
  name: string;
  /** What ELEVATE uses it for, in plain words. */
  purpose: string;
  /** The plan we assume we are on (editable text is not needed: it is a label for the executives' summary). */
  plan: string;
  /** What moving up costs or buys, for the executives. Approximate; check the vendor's page. */
  upgrade: string;
  link: string;
  /** When these defaults were last compared with the vendor's page. */
  checked: string;
  metrics: MetricDef[];
};

export const SERVICES: ServiceDef[] = [
  {
    key: "upstash",
    name: "Upstash Redis",
    purpose: "Rate limiting (sign-in, uploads, downloads, clock). Without it, Postgres counters take over.",
    plan: "Free",
    upgrade: "Pay-as-you-go is about $0.20 per 100,000 commands with a spending cap you set.",
    link: "https://upstash.com/pricing/redis",
    checked: "2026-12",
    metrics: [{ key: "commands", label: "Commands this month", unit: "commands", period: "month", defaultLimit: 500_000, source: "api", note: "Read from Upstash with a read-only key when UPSTASH_EMAIL, UPSTASH_API_KEY and UPSTASH_DATABASE_ID are set; otherwise type it from the Upstash console." }],
  },
  {
    key: "inngest",
    name: "Inngest",
    purpose: "Background jobs: reminders, hours rebuilds, imports, health checks.",
    plan: "Hobby (free)",
    upgrade: "The Pro plan is a monthly fee (around $75 to $100) with about a million executions. Check Inngest's pricing page.",
    link: "https://www.inngest.com/pricing",
    checked: "2026-12",
    metrics: [{ key: "runs", label: "Job runs this month", unit: "runs", period: "month", defaultLimit: 50_000, source: "counted", note: "Counts every scheduled job run ELEVATE records (including runs started by the host backup). Inngest also counts steps, so its own dashboard can read higher: type its figure in and the larger one is shown." }],
  },
  {
    key: "resend",
    name: "Resend",
    purpose: "Email, when Resend is the chosen provider.",
    plan: "Free",
    upgrade: "The paid plan starts around $20 a month for about 50,000 emails.",
    link: "https://resend.com/pricing",
    checked: "2026-12",
    metrics: [
      { key: "emails_day", label: "Emails today", unit: "emails", period: "day", defaultLimit: 100, source: "counted", note: "Every email ELEVATE sent through Resend today (UTC), counted when it is sent: queue mail, invitations, applicant and e-sign mail, incident alerts. A blind copy counts as one more. Counting started when this page was added." },
      { key: "emails_month", label: "Emails this month", unit: "emails", period: "month", defaultLimit: 3_000, source: "counted", note: "Every email ELEVATE sent through Resend this month. Each recipient counts once. Counting started when this page was added." },
    ],
  },
  {
    key: "brevo",
    name: "Brevo",
    purpose: "Email, when Brevo is the chosen provider.",
    plan: "Free",
    upgrade: "Paid plans start around $9 a month and lift the daily cap. Check Brevo's pricing page.",
    link: "https://www.brevo.com/pricing/",
    checked: "2026-12",
    metrics: [
      { key: "emails_day", label: "Emails today", unit: "emails", period: "day", defaultLimit: 300, source: "counted", note: "With BREVO_API_KEY set on the server this is Brevo's own count for today (it includes sign-in emails Supabase sends through Brevo). Without it, only the emails ELEVATE itself sent through Brevo, counted when they are sent." },
      { key: "emails_month", label: "Emails this month", unit: "emails", period: "month", defaultLimit: 9_000, source: "counted", note: "Brevo's free plan is a daily cap, so this is just 300 a day over the month." },
    ],
  },
  {
    key: "supabase",
    name: "Supabase",
    purpose: "The database, sign-in and private file storage.",
    plan: "Pro",
    upgrade: "We are on Pro (about $25 a month). Past the included amounts Supabase bills extra instead of stopping: about $0.125 per GB of database disk, $0.021 per GB of files and $0.09 per GB of traffic. A bigger database also needs a bigger compute size; ask the Super Admin to check Supabase > Settings > Billing.",
    link: "https://supabase.com/pricing",
    checked: "2026-12",
    metrics: [
      { key: "db_size", label: "Database size", unit: "MB", period: "now", defaultLimit: 8_192, source: "counted", note: "The size of the whole database, read from Postgres, against the 8 GB of disk Pro includes. The disk grows by itself and the extra is billed." },
      { key: "storage_size", label: "File storage", unit: "MB", period: "now", defaultLimit: 102_400, source: "counted", note: "Total size of every stored file (documents, videos, screenshots), read from Supabase Storage." },
      { key: "egress_gb", label: "Traffic out this month", unit: "GB", period: "month", defaultLimit: 250, source: "manual", note: "Type it from Supabase > Settings > Usage. Supabase does not give it to the database." },
    ],
  },
  {
    key: "vercel",
    name: "Vercel",
    purpose: "Hosts the ELEVATE, Safe Voice and Learn sites.",
    plan: "Pro",
    upgrade: "We are on Pro ($20 a month per member, with a $20 monthly usage credit). Past the included amounts Vercel bills per use instead of stopping. Ask the Super Admin to check Vercel > Usage > Spend.",
    link: "https://vercel.com/pricing",
    checked: "2026-12",
    metrics: [
      { key: "bandwidth_gb", label: "Bandwidth this month", unit: "GB", period: "month", defaultLimit: 1_000, source: "manual", note: "Type it from Vercel > Usage." },
      { key: "invocations", label: "Function calls this month", unit: "calls", period: "month", defaultLimit: 1_000_000, source: "manual", note: "Type it from Vercel > Usage. The Pro allowance was not confirmed when this was written, so compare it with Vercel and edit the limit if it differs." },
    ],
  },
  {
    key: "sentry",
    name: "Sentry",
    purpose: "Error reports, with no personal data.",
    plan: "Developer (free)",
    upgrade: "The Team plan is about $26 a month. Check Sentry's pricing page.",
    link: "https://sentry.io/pricing/",
    checked: "2026-12",
    metrics: [{ key: "errors", label: "Errors this month", unit: "errors", period: "month", defaultLimit: 5_000, source: "api", note: "Read from Sentry when SENTRY_AUTH_TOKEN (org:read) and SENTRY_ORG_SLUG are set; otherwise type it from Sentry > Stats." }],
  },
  {
    key: "cloudflare",
    name: "Cloudflare Calls",
    purpose: "Video and audio for Messages calls.",
    plan: "Free allowance",
    upgrade: "After the free 1,000 GB a month, it costs about $0.05 per GB. The full detail is on the Calls settings page.",
    link: "https://developers.cloudflare.com/realtime/",
    checked: "2026-12",
    metrics: [{ key: "media_gb", label: "Call media this month", unit: "GB", period: "month", defaultLimit: 1_000, source: "counted", note: "Cloudflare's own month-to-date traffic when the Calls analytics token is set (the same reading as the Calls page); until then our estimate (participant-minutes times a typical bitrate)." }],
  },
  {
    key: "jibble",
    name: "Jibble",
    purpose: "Screenshots, and hours for people on the Jibble clock.",
    plan: "Paid per person",
    upgrade: "Priced per active person. Counting people on the Jibble clock is on the Jibble settings page.",
    link: "https://www.jibble.io/pricing",
    checked: "2026-12",
    metrics: [{ key: "people", label: "People on Jibble", unit: "people", period: "now", defaultLimit: 150, source: "counted", note: "People with a linked Jibble account who are still active. Set the limit to the seats the Jibble plan includes." }],
  },
  {
    key: "gifs",
    name: "GIF search (Klipy or Giphy)",
    purpose: "The GIF picker in Messages.",
    plan: "Free key",
    upgrade: "Giphy's free key is rate limited and asks you to apply for a production key; Klipy is free. Check the provider's page.",
    link: "https://developers.giphy.com/",
    checked: "2026-12",
    metrics: [{ key: "requests", label: "GIF searches this month", unit: "searches", period: "month", defaultLimit: 30_000, source: "counted", note: "Searches ELEVATE sent to the provider this month (repeats answered from memory are not counted). Counting started when this was added." }],
  },
];

export const metricId = (service: string, metric: string) => `${service}.${metric}`;

export function findMetric(service: string, metric: string): { service: ServiceDef; metric: MetricDef } | null {
  const s = SERVICES.find((x) => x.key === service);
  const m = s?.metrics.find((x) => x.key === metric);
  return s && m ? { service: s, metric: m } : null;
}
