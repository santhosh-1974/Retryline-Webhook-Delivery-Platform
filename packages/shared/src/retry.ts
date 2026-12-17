export const MAX_DELIVERY_ATTEMPTS = 8;

/** Retry delays in seconds after failures 1..7 (for up to 8 total attempts). */
export const RETRY_DELAYS_SECONDS = [60, 300, 1800, 7200, 18000, 36000, 86400] as const;

export const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * Compute retry delay in milliseconds with +/- 20% random jitter.
 * `failureCount` is the number of failed attempts so far (1-indexed).
 */
export function computeRetryDelayMs(
  failureCount: number,
  randomFn: () => number = Math.random,
): number {
  const index = Math.min(Math.max(failureCount - 1, 0), RETRY_DELAYS_SECONDS.length - 1);
  const baseSeconds = RETRY_DELAYS_SECONDS[index]!;
  const jitterFactor = 0.8 + randomFn() * 0.4;
  return Math.round(baseSeconds * 1000 * jitterFactor);
}

/**
 * Parse an HTTP `Retry-After` header (integer seconds or HTTP-date) capped at 24 hours.
 * Returns null if missing or invalid.
 */
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) return null;
    return Math.min(Math.max(seconds * 1000, 0), MAX_RETRY_AFTER_MS);
  }

  const targetMs = Date.parse(trimmed);
  if (Number.isNaN(targetMs)) return null;
  return Math.min(Math.max(targetMs - nowMs, 0), MAX_RETRY_AFTER_MS);
}
