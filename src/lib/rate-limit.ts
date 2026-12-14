const gRl = globalThis as unknown as {
  __capdeskRateLimits?: Map<string, number[]>;
};

function getBuckets(): Map<string, number[]> {
  if (!gRl.__capdeskRateLimits) {
    gRl.__capdeskRateLimits = new Map();
  }
  return gRl.__capdeskRateLimits;
}

export function checkSlidingWindowRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
  nowMs?: number;
}): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const now = params.nowMs ?? Date.now();
  const buckets = getBuckets();
  const list = (buckets.get(params.key) ?? []).filter((ts) => now - ts < params.windowMs);

  if (list.length >= params.limit) {
    const oldest = list[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + params.windowMs - now) / 1000));
    buckets.set(params.key, list);
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  list.push(now);
  buckets.set(params.key, list);
  return {
    allowed: true,
    remaining: Math.max(0, params.limit - list.length),
    retryAfterSeconds: 0,
  };
}

export function resetRateLimitsForTests() {
  getBuckets().clear();
}
