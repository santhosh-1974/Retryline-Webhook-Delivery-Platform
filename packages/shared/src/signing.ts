import crypto from 'node:crypto';

const SECRET_PREFIX = 'whsec_';

/** Decode `whsec_<base64 of 32 bytes>` into its raw 32-byte HMAC key. */
export function decodeEndpointSecret(secret: string): Buffer {
  if (!secret.startsWith(SECRET_PREFIX)) {
    throw new Error('Endpoint secret must start with whsec_');
  }
  const keyBytes = Buffer.from(secret.slice(SECRET_PREFIX.length), 'base64');
  if (keyBytes.length !== 32) {
    throw new Error('Endpoint secret must decode to 32 bytes');
  }
  return keyBytes;
}

/** Compute a single `v1,<base64>` HMAC-SHA256 signature over `${id}.${timestamp}.${body}`. */
export function computeWebhookSignatureToken(
  eventId: string,
  timestampSeconds: number,
  payloadText: string,
  secret: string,
): string {
  const keyBytes = decodeEndpointSecret(secret);
  const signedContent = `${eventId}.${timestampSeconds}.${payloadText}`;
  const mac = crypto.createHmac('sha256', keyBytes).update(signedContent, 'utf8').digest('base64');
  return `v1,${mac}`;
}

/** Build the `webhook-signature` header value (space-separated signatures during rotation). */
export function signWebhookPayload(
  eventId: string,
  timestampSeconds: number,
  payloadText: string,
  secrets: string[],
): string {
  return secrets
    .map((secret) => computeWebhookSignatureToken(eventId, timestampSeconds, payloadText, secret))
    .join(' ');
}

export interface VerifyWebhookSignatureInput {
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  secrets: string[];
  toleranceSeconds?: number;
  nowSeconds?: number;
}

function getSingleHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'string') return value[0];
  return null;
}

/**
 * Constant-time webhook signature verification matching the documented receiver steps.
 * Rejects missing headers, timestamps older/newer than `toleranceSeconds` (default 300 s),
 * and mismatched HMAC digests.
 */
export function verifyWebhookSignature(input: VerifyWebhookSignatureInput): boolean {
  const eventId = getSingleHeader(input.headers, 'webhook-id');
  const timestampRaw = getSingleHeader(input.headers, 'webhook-timestamp');
  const signatureHeader = getSingleHeader(input.headers, 'webhook-signature');

  if (!eventId || !timestampRaw || !signatureHeader) return false;
  if (!/^\d+$/.test(timestampRaw.trim())) return false;

  const timestamp = Number(timestampRaw.trim());
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = input.toleranceSeconds ?? 300;
  if (Math.abs(nowSeconds - timestamp) > tolerance) {
    return false;
  }

  const tokens = signatureHeader
    .trim()
    .split(/\s+/)
    .filter((token) => token.startsWith('v1,'));
  if (tokens.length === 0) return false;

  for (const secret of input.secrets) {
    let expected: string;
    try {
      expected = computeWebhookSignatureToken(eventId, timestamp, input.rawBody, secret);
    } catch {
      continue;
    }
    const expectedBuf = Buffer.from(expected, 'utf8');
    for (const token of tokens) {
      const actualBuf = Buffer.from(token, 'utf8');
      if (
        actualBuf.length === expectedBuf.length &&
        crypto.timingSafeEqual(actualBuf, expectedBuf)
      ) {
        return true;
      }
    }
  }

  return false;
}
