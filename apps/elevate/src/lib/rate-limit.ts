import "server-only";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { headers } from "next/headers";
import { checkChain, hashKey, memoryAllow, type BreakerState, type Tier } from "./rate-limit-chain";
import { postgresAllow } from "./rate-limit-postgres";

type Policy = { requests: number; window: `${number} ${"s" | "m" | "h"}` };

// Login, careers apply and Safe Voice endpoints (CLAUDE.md). Add policies as they are built.
export const POLICIES = {
  login: { requests: 8, window: "10 m" },
  /** "Sign in with Google": no password to guess, and many people share one address, so this only stops floods. */
  loginOauth: { requests: 200, window: "10 m" },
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
  /** The ELEVATE Tracker: asking for an enrollment code (per person). */
  trackerEnroll: { requests: 10, window: "1 h" },
  /** The app trading a code for a token (per address). An office or a mobile network puts many people behind one address, and a code cannot be guessed. */
  trackerConnect: { requests: 60, window: "10 m" },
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
 * already shows, so it stays up too, and a signed-in person can still get a tracker code for their own computer. Login, uploads and the rest still fail closed.
 */
const FAIL_OPEN: ReadonlySet<keyof typeof POLICIES> = new Set(["clock", "presence", "careersFeed", "trackerIngest", "trackerEnroll"]);

/** Whether a request may go ahead when the limiter is missing or down. */
export function allowWhenLimiterUnavailable(policy: keyof typeof POLICIES, production: boolean): boolean {
  return FAIL_OPEN.has(policy) || !production;
}

/**
 * Policies checked many times a minute by everyone (presence pings, tracker uploads, thumbnails, GIF previews, call media, search).
 * When Redis is unavailable they use a per-instance counter instead of Postgres, so they cannot crowd out page queries.
 */
const MEMORY_ONLY: ReadonlySet<keyof typeof POLICIES> = new Set(["clock", "presence", "trackerIngest", "evidence", "gifPreview", "callMedia", "search"]);
/** Redis tiers get a short budget for these when attendance is involved: the clock must never wait on the limiter. */
const FAST_TIMEOUT_MS = 400;

const windowSeconds = (w: string) => {
  const [n, unit] = w.split(" ");
  return Number(n) * (unit === "s" ? 1 : unit === "m" ? 60 : 3600);
};

function envPair(urlVar: string, tokenVar: string): { url: string; token: string } | null {
  // eslint-disable-next-line security/detect-object-injection -- fixed variable names from getTiers
  const url = process.env[urlVar];
  // eslint-disable-next-line security/detect-object-injection -- fixed variable names from getTiers
  const token = process.env[tokenVar];
  return url && token ? { url, token } : null;
}

/** Upstash: the sliding window from @upstash/ratelimit. */
function upstashTier(): Tier | null {
  const cfg = envPair("UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN");
  if (!cfg) return null;
  const client = new Redis(cfg);
  const limiters = new Map<string, Ratelimit>();
  return {
    name: "upstash",
    check: async (policy, key) => {
      let limiter = limiters.get(policy);
      if (!limiter) {
        const p = POLICIES[policy as keyof typeof POLICIES];
        // timeout: 0 turns off the library's own timeout, which would answer "allowed" when Redis is slow; the chain has its own.
        limiter = new Ratelimit({ redis: client, limiter: Ratelimit.slidingWindow(p.requests, p.window), prefix: `elevate:${policy}`, timeout: 0 });
        limiters.set(policy, limiter);
      }
      return (await limiter.limit(key)).success;
    },
  };
}

/**
 * The backup Redis (a plain Redis behind an Upstash-compatible REST proxy, see ops/redis-fallback). Plain Redis refuses the Lua script
 * @upstash/ratelimit sends (it uses an Upstash-only flag), so this tier uses a fixed window of two ordinary commands: INCR, then EXPIRE on the first hit.
 */
function backupRedisTier(): Tier | null {
  const cfg = envPair("FALLBACK_REDIS_REST_URL", "FALLBACK_REDIS_REST_TOKEN");
  if (!cfg) return null;
  const client = new Redis(cfg);
  return {
    name: "backup-redis",
    check: async (policy, key) => {
      const p = POLICIES[policy as keyof typeof POLICIES];
      const seconds = windowSeconds(p.window);
      const bucket = Math.floor(Date.now() / 1000 / seconds);
      const redisKey = `elevate:${policy}:${hashKey(policy, key)}:${bucket}`;
      const [count] = await client.pipeline().incr(redisKey).expire(redisKey, seconds * 2, "NX").exec<[number, number]>();
      return count <= p.requests;
    },
  };
}

let tiers: Tier[] | undefined;
const breaker: BreakerState = new Map();
let lastTier: string | undefined;

function getTiers(): Tier[] {
  if (!tiers) {
    const candidates: (Tier | null)[] = [
      upstashTier(),
      backupRedisTier(),
      {
        name: "postgres",
        alwaysTry: true,
        check: async (policy, key) => {
          const p = POLICIES[policy as keyof typeof POLICIES];
          // The busiest policies never touch the database: they would queue behind page queries (see MEMORY_ONLY).
          if (MEMORY_ONLY.has(policy as keyof typeof POLICIES)) return memoryAllow(policy, key, p.requests, windowSeconds(p.window));
          return postgresAllow(policy, key, p.requests, windowSeconds(p.window));
        },
      },
    ];
    tiers = candidates.filter((t): t is Tier => t !== null);
  }
  return tiers;
}

export async function clientIp(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
}

/**
 * "limited" means the key is over its limit. "unavailable" means no tier could answer and the policy fails closed, so a caller can say
 * that instead of blaming the person. Tries Upstash, then the backup Redis, then Postgres counters (rate-limit-chain.ts), so running out of
 * Upstash's free quota never locks people out. In development with no Redis configured it allows everything.
 */
export async function checkRequest(policy: keyof typeof POLICIES, key: string): Promise<"ok" | "limited" | "unavailable"> {
  const production = process.env.NODE_ENV === "production";
  const hasRedis = getTiers().length > 1; // Postgres is always there
  if (!hasRedis && !production) return "ok";

  const result = await checkChain(getTiers(), policy, key, breaker, Date.now, FAIL_OPEN.has(policy) ? FAST_TIMEOUT_MS : undefined);
  if (!result) {
    console.error("rate limiter unavailable:", policy); // no key or request data
    return allowWhenLimiterUnavailable(policy, true) ? "ok" : "unavailable";
  }
  if (result.tier !== lastTier) {
    lastTier = result.tier;
    if (result.tier !== "upstash") console.warn("rate limiter is using:", result.tier);
  }
  return result.allowed ? "ok" : "limited";
}

/** Returns true if the request may proceed (see checkRequest). */
export async function allowRequest(policy: keyof typeof POLICIES, key: string): Promise<boolean> {
  return (await checkRequest(policy, key)) === "ok";
}
