import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

// Rate limits for the public endpoint (the handoff). Upstash is tried first, then an optional backup Redis (FALLBACK_REDIS_REST_*, ops/redis-fallback).
// With neither answering, requests are allowed in development and refused in production (fail closed).

type Policy = { requests: number; window: `${number} ${"s" | "m" | "h"}` };

export const POLICIES = {
  /** Handoff attempts per address: a person opens training a few times, never dozens. */
  handoff: { requests: 20, window: "10 m" },
  /** The player and exam calls, per person: a heartbeat every 30 seconds plus clicks stays far below this. */
  api: { requests: 600, window: "10 m" },
  /** The public certificate check, per address. */
  verify: { requests: 30, window: "10 m" },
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
        limiter = new Ratelimit({ redis: main, limiter: Ratelimit.slidingWindow(p.requests, p.window), prefix: `learn:${policy}`, timeout: 0 });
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
      const redisKey = `learn:${policy}:${await sha256(`${policy}:${key}`)}:${Math.floor(now / 1000 / seconds)}`;
      const [count] = await withTimeout(spare.pipeline().incr(redisKey).expire(redisKey, seconds * 2, "NX").exec<[number, number]>(), TIMEOUT_MS);
      downUntil.delete("backup");
      return count <= p.requests;
    } catch {
      downUntil.set("backup", now + 2 * 60 * 1000);
    }
  }
  return null;
}

/** The address as the host forwards it. Used only as a limiter key; never stored or logged by this app. */
export function addressOf(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

export async function allow(policy: PolicyName, key: string, production = process.env.NODE_ENV === "production"): Promise<boolean> {
  if (!getUpstash() && !getBackup()) return !production;
  const result = await check(policy, key);
  if (result === null) {
    console.error("rate limiter unavailable");
    return !production;
  }
  return result;
}
