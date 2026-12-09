import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { limiterKey } from "./codes";

// Rate limits for the public endpoints (CLAUDE.md: Safe Voice endpoints are rate limited). The app never stores or logs an address.
// The limiter needs *some* key, so it gets a keyed hash of the address that changes every UTC day (limiterKey) and lives only inside
// Upstash for the length of the window; the real address is never written anywhere. Upstash is tried first, then an optional backup Redis (FALLBACK_REDIS_REST_*; keys there are the same keyed hashes).
// With neither answering, requests are allowed in development and refused in production (fail closed).

type Policy = { requests: number; window: `${number} ${"s" | "m" | "h"}` };

export const POLICIES = {
  /** Sending a report, per address: a handful an hour is plenty for a person. */
  submit: { requests: 5, window: "1 h" },
  /** Opening or replying to a case, per address. */
  open: { requests: 20, window: "10 m" },
  /** Tries against one case code, from anywhere (a wrong or unknown code counts the same). */
  perCode: { requests: 10, window: "15 m" },
} satisfies Record<string, Policy>;

export type PolicyName = keyof typeof POLICIES;

let upstash: Redis | null | undefined;
let backup: Redis | null | undefined;
const limiters = new Map<string, Ratelimit>();
/** When each tier may be tried again (ms since epoch): a tier that failed is skipped for a while so a dead one costs one call, not one per request. */
const downUntil = new Map<string, number>();
const TIMEOUT_MS = 1500;

function getUpstash() {
  if (upstash === undefined) {
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    upstash = url && token ? new Redis({ url, token }) : null;
  }
  return upstash;
}

/** An optional plain Redis behind an Upstash-compatible REST proxy (ops/redis-fallback), used when Upstash is over its free quota. */
function getBackup() {
  if (backup === undefined) {
    const url = process.env.FALLBACK_REDIS_REST_URL;
    const token = process.env.FALLBACK_REDIS_REST_TOKEN;
    backup = url && token ? new Redis({ url, token }) : null;
  }
  return backup;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e: unknown) => { clearTimeout(timer); reject(e); },
    );
  });
}

const windowSeconds = (w: string) => {
  const [n, unit] = w.split(" ");
  return Number(n) * (unit === "s" ? 1 : unit === "m" ? 60 : 3600);
};

const sha256 = async (text: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("");

/** Tries Upstash, then the backup Redis. Returns null when neither can answer. */
async function check(policy: PolicyName, key: string, now = Date.now()): Promise<boolean | null> {
  // eslint-disable-next-line security/detect-object-injection -- `policy` is a typed key of POLICIES
  const p = POLICIES[policy];
  const main = getUpstash();
  if (main && (downUntil.get("upstash") ?? 0) <= now) {
    try {
      let limiter = limiters.get(policy);
      if (!limiter) {
        // timeout: 0 turns off the library's own timeout (it would answer "allowed" when Redis is slow); this function has its own.
        limiter = new Ratelimit({ redis: main, limiter: Ratelimit.slidingWindow(p.requests, p.window), prefix: `safevoice:${policy}`, timeout: 0 });
        limiters.set(policy, limiter);
      }
      const { success } = await withTimeout(limiter.limit(key), TIMEOUT_MS);
      downUntil.delete("upstash");
      return success;
    } catch (error) {
      const quota = /limit|quota|exceed/i.test(error instanceof Error ? error.message : String(error));
      downUntil.set("upstash", now + (quota ? 30 : 2) * 60 * 1000);
    }
  }
  const spare = getBackup();
  if (spare && (downUntil.get("backup") ?? 0) <= now) {
    try {
      // Plain Redis refuses the Lua script @upstash/ratelimit sends, so this tier is a fixed window of two ordinary commands.
      const seconds = windowSeconds(p.window);
      const redisKey = `safevoice:${policy}:${await sha256(`${policy}:${key}`)}:${Math.floor(now / 1000 / seconds)}`;
      const [count] = await withTimeout(spare.pipeline().incr(redisKey).expire(redisKey, seconds * 2, "NX").exec<[number, number]>(), TIMEOUT_MS);
      downUntil.delete("backup");
      return count <= p.requests;
    } catch {
      downUntil.set("backup", now + 2 * 60 * 1000);
    }
  }
  return null;
}

export const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);

/** The address as the host forwards it: used to make a limiter key in memory, never stored or logged. */
export function addressOf(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

export async function allow(policy: PolicyName, scope: string, value: string, pepper: string, production = process.env.NODE_ENV === "production"): Promise<boolean> {
  if (!getUpstash() && !getBackup()) return !production;
  const result = await check(policy, limiterKey(scope, value, pepper, utcDay()));
  if (result === null) {
    console.error("rate limiter unavailable"); // no key, address or request data
    return !production;
  }
  return result;
}
