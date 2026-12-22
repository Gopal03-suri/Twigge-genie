export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
}

export interface SlidingWindowRateLimiter {
  check(key: string, nowMs?: number): RateLimitResult;
  reset(key?: string): void;
}

export function createSlidingWindowRateLimiter(options: {
  maxRequests: number;
  windowMs: number;
}): SlidingWindowRateLimiter {
  const { maxRequests, windowMs } = options;
  const buckets = new Map<string, number[]>();

  return {
    check(key: string, nowMs = Date.now()): RateLimitResult {
      const cutoff = nowMs - windowMs;
      const existing = buckets.get(key) ?? [];
      const recent = existing.filter((ts) => ts > cutoff);

      if (recent.length >= maxRequests) {
        const oldest = recent[0] ?? nowMs;
        const resetAtMs = oldest + windowMs;
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((resetAtMs - nowMs) / 1000)
        );
        buckets.set(key, recent);
        return {
          allowed: false,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds,
        };
      }

      recent.push(nowMs);
      buckets.set(key, recent);

      // Opportunistically prune idle keys to bound memory growth.
      if (buckets.size > 1000) {
        for (const [bucketKey, timestamps] of buckets) {
          if (timestamps.every((ts) => ts <= cutoff)) {
            buckets.delete(bucketKey);
          }
        }
      }

      const oldest = recent[0] ?? nowMs;
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - recent.length),
        resetAtMs: oldest + windowMs,
        retryAfterSeconds: 0,
      };
    },

    reset(key?: string): void {
      if (key === undefined) {
        buckets.clear();
      } else {
        buckets.delete(key);
      }
    },
  };
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

// Generous default so normal test/eval runs (e.g. 40 intents) are never blocked.
export const evalTokenRateLimiter = createSlidingWindowRateLimiter({
  maxRequests: parsePositiveInt(process.env.EVAL_TOKEN_RATE_LIMIT_MAX, 120),
  windowMs: parsePositiveInt(
    process.env.EVAL_TOKEN_RATE_LIMIT_WINDOW_MS,
    60_000
  ),
});

export function getClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "local";
}
