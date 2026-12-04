import "server-only";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { headers } from "next/headers";

type Policy = { requests: number; window: `${number} ${"s" | "m" | "h"}` };

// Login, careers apply and Safe Voice endpoints (CLAUDE.md). Add policies as they are built.
export const POLICIES = {
  login: { requests: 8, window: "10 m" },
  signup: { requests: 5, window: "1 h" },
  passwordReset: { requests: 5, window: "1 h" },
  mfa: { requests: 10, window: "10 m" },
  reveal: { requests: 30, window: "10 m" },
  upload: { requests: 60, window: "10 m" }, // room for a bulk upload of a few dozen files
  /** Sending a document to many people: the browser sends batches of 10, so 60 requests is 600 people per 10 minutes. */
  signSend: { requests: 60, window: "10 m" },
  /** The pre-send check of everyone's details (reads records only, nothing is stored). */
  signCheck: { requests: 120, window: "10 m" },
  download: { requests: 60, window: "10 m" },
  /** Screenshots shown in the page (thumbnails and the full-size viewer): a page of reports can load a few dozen. */
  evidence: { requests: 300, window: "10 m" },
  /** Messages on a report or request. */
  reportMessage: { requests: 30, window: "10 m" },
  clock: { requests: 30, window: "10 m" },
  /** The ELEVATE Tracker: asking for an enrollment code (per person) and trading one for a token (per address). */
  trackerEnroll: { requests: 10, window: "1 h" },
  /** The tracker app uploading activity and screenshots (per device). It must never break the clock, so it fails open. */
  trackerIngest: { requests: 120, window: "10 m" },
  presence: { requests: 60, window: "10 m" },
  /** Public applications, per address. */
  careers: { requests: 5, window: "1 h" },
  /** The public job feed read by the company's website, per address (the cache in front of it answers most requests). */
  careersFeed: { requests: 120, window: "10 m" },
  /** The public "verify a document" check, per address. */
  verify: { requests: 30, window: "10 m" },
  /** An outside signer asking for an emailed code (per link), checking a code (per link), and everything else on their pages (per address). */
  signCode: { requests: 5, window: "1 h" },
  signVerify: { requests: 20, window: "10 m" },
  signPublic: { requests: 120, window: "10 m" },
  /** A client opening an applicant pool link, its resumes and videos (per address), and answering on one link (per link). */
  sharePublic: { requests: 300, window: "10 m" },
  /** The same, per link (keyed by the token's hash), so a forwarded link opened from many addresses still has a ceiling. */
  sharePublicLink: { requests: 600, window: "10 m" },
  shareRespond: { requests: 60, window: "10 m" },
  /** Support tickets: a few an hour per person. */
  support: { requests: 5, window: "1 h" },
  /** Privacy incident reports and replies: a few an hour per person (a real incident is rare; this stops a flood). */
  incident: { requests: 10, window: "1 h" },
  /** Opening ELEVATE Learn (the sign-in handoff), per person. */
  learnLaunch: { requests: 20, window: "10 m" },
  /** GIF search: a few per person, and one company-wide budget under GIPHY's free allowance of 100 calls an hour (cached answers cost nothing). */
  gifSearch: { requests: 30, window: "10 m" },
  gifSearchCompany: { requests: 90, window: "1 h" },
  /** GIF previews in the picker (a search shows up to 24, and people scroll and search a lot). */
  gifPreview: { requests: 600, window: "10 m" },
  /** Starting a call rings everyone in the chat, so a few per person; joining and each media step are more frequent. */
  callRing: { requests: 20, window: "10 m" },
  callJoin: { requests: 60, window: "10 m" },
  callMedia: { requests: 600, window: "10 m" },
  /** "Refresh this week" on hours review: it rebuilds days, so a few per person. */
  hoursRefresh: { requests: 5, window: "5 m" },
  /** The header search box (it asks as people type, so the allowance is generous). */
  search: { requests: 200, window: "10 m" },
} satisfies Record<string, Policy>;

/**
 * Attendance must never depend on the rate limiter: if the limiter is not configured or cannot be reached, the clock and the
 * "still here" ping keep working (the clock has its own state checks and lock). The public job feed only shows what the public careers page
 * already shows, so it stays up too. Login, uploads and the rest still fail closed.
 */
const FAIL_OPEN: ReadonlySet<keyof typeof POLICIES> = new Set(["clock", "presence", "careersFeed", "trackerIngest"]);

/** Whether a request may go ahead when the limiter is missing or down. */
export function allowWhenLimiterUnavailable(policy: keyof typeof POLICIES, production: boolean): boolean {
  return FAIL_OPEN.has(policy) || !production;
}

let redis: Redis | null | undefined;
const limiters = new Map<string, Ratelimit>();

function getRedis() {
  if (redis === undefined) {
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    redis = url && token ? new Redis({ url, token }) : null;
  }
  return redis;
}

export async function clientIp(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
}

/**
 * Returns true if the request may proceed. Without Upstash configured it allows
 * requests in development and denies them in production (fail closed).
 */
export async function allowRequest(policy: keyof typeof POLICIES, key: string): Promise<boolean> {
  const client = getRedis();
  if (!client) return allowWhenLimiterUnavailable(policy, process.env.NODE_ENV === "production");

  let limiter = limiters.get(policy);
  if (!limiter) {
    // eslint-disable-next-line security/detect-object-injection -- `policy` is a typed key of POLICIES
    const p = POLICIES[policy];
    limiter = new Ratelimit({
      redis: client,
      limiter: Ratelimit.slidingWindow(p.requests, p.window),
      prefix: `elevate:${policy}`,
    });
    limiters.set(policy, limiter);
  }
  try {
    const { success } = await limiter.limit(key);
    return success;
  } catch {
    console.error("rate limiter unavailable:", policy); // no key or request data
    return allowWhenLimiterUnavailable(policy, true);
  }
}
