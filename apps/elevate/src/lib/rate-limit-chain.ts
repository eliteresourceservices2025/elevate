import { createHash } from "node:crypto";

// The rate limiter's backup chain. Pure logic with no Redis or database in it, so it is tested with fake tiers.
// Tiers are tried in order (Upstash, the backup Redis, Postgres). A tier that fails is skipped for a while (a "breaker"), so a dead
// tier costs one failed call per cooldown instead of one per request. If every tier fails the caller applies its own fail-open or fail-closed rule.

export type Tier = {
  name: string;
  /** True if the request may go ahead. Throws if the tier cannot answer. */
  check: (policy: string, key: string) => Promise<boolean>;
  /** The last resort is always tried and never skipped. */
  alwaysTry?: boolean;
};

export type ChainResult = { allowed: boolean; tier: string } | null;

export const TIER_TIMEOUT_MS = 1500;
const COOLDOWN_MS = 2 * 60 * 1000;
/** A quota error will not clear until the month turns over, so re-probe rarely. */
const QUOTA_COOLDOWN_MS = 30 * 60 * 1000;

/** Upstash answers "max request limit exceeded" style errors when the free quota is gone. */
export function isQuotaError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /limit|quota|exceed/i.test(text);
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** When each tier may be tried again (ms since epoch), by tier name. */
export type BreakerState = Map<string, number>;

export async function checkChain(tiers: Tier[], policy: string, key: string, state: BreakerState, now: () => number = Date.now, timeoutMs = TIER_TIMEOUT_MS): Promise<ChainResult> {
  for (const tier of tiers) {
    const downUntil = state.get(tier.name) ?? 0;
    if (!tier.alwaysTry && downUntil > now()) continue;
    try {
      const allowed = await withTimeout(tier.check(policy, key), timeoutMs);
      state.delete(tier.name);
      return { allowed, tier: tier.name };
    } catch (error) {
      state.set(tier.name, now() + (isQuotaError(error) ? QUOTA_COOLDOWN_MS : COOLDOWN_MS));
    }
  }
  return null;
}

/** A keyed-free SHA-256 of the limiter key, so the fallback stores never hold an address or email in plain text. */
export function hashKey(policy: string, key: string): string {
  return createHash("sha256").update(`${policy}:${key}`).digest("hex");
}

/**
 * Per-instance fixed-window counter for the busiest policies when Redis is unavailable. It costs no database or network call, so the
 * clock, presence pings and thumbnails never queue behind it. Instances do not share counts, so this is a rough ceiling only.
 */
const memoryWindows = new Map<string, { windowEnd: number; count: number }>();
export function memoryAllow(policy: string, key: string, requests: number, windowSeconds: number, nowMs: number = Date.now()): boolean {
  if (memoryWindows.size > 5000) for (const [k, w] of memoryWindows) if (w.windowEnd <= nowMs) memoryWindows.delete(k);
  const id = `${policy}:${key}`;
  let w = memoryWindows.get(id);
  if (!w || w.windowEnd <= nowMs) {
    w = { windowEnd: nowMs + windowSeconds * 1000, count: 0 };
    memoryWindows.set(id, w);
  }
  w.count += 1;
  return w.count <= requests;
}
