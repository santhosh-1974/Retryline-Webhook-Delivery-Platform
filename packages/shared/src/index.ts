import crypto from 'node:crypto';
import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import net from 'node:net';
import { z } from 'zod';

export type IdPrefix = 'usr' | 'app' | 'key' | 'ep' | 'evt' | 'del' | 'att';

/** Generate a prefixed random identifier suitable for database primary keys. */
export function createId(prefix: IdPrefix): string {
  return `${prefix}_${crypto.randomBytes(16).toString('base64url')}`;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}

/** Build the standard API error envelope `{ error: { code, message } }`. */
export function errorBody(code: string, message: string): ApiErrorBody {
  return { error: { code, message } };
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const sorted: Record<string, unknown> = {};
    for (const [key, entryValue] of entries) {
      sorted[key] = canonicalizeValue(entryValue);
    }
    return sorted;
  }
  return value;
}

/** Serialize an arbitrary JSON value with sorted object keys for deterministic hashing. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export interface EventRequestHashInput {
  type: string;
  data: Record<string, unknown>;
  orderingKey?: string | null;
}

/** Compute SHA-256 hex digest of canonical JSON for `{ type, data, orderingKey }`. */
export function computeRequestHash(input: EventRequestHashInput): string {
  const payload = canonicalJson({
    type: input.type,
    data: input.data,
    orderingKey: input.orderingKey ?? null,
  });
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

export const EVENT_TYPE_REGEX = /^[a-z0-9_.-]+$/;
export const MAX_EVENT_BODY_BYTES = 256 * 1024;

export const createEventBodySchema = z.object({
  type: z.string().min(1).max(100).regex(EVENT_TYPE_REGEX, 'Event type must match ^[a-z0-9_.-]+$'),
  data: z.record(z.string(), z.unknown()),
  orderingKey: z.string().min(1).max(128).optional(),
});

export type CreateEventBody = z.infer<typeof createEventBodySchema>;

/** Format the exact outbound webhook body string stored in `events.payload_text`. */
export function formatOutboundPayload(
  id: string,
  type: string,
  createdAtIso: string,
  data: Record<string, unknown>,
): string {
  return JSON.stringify({
    id,
    type,
    createdAt: createdAtIso,
    data,
  });
}

/** Hash a raw API key using SHA-256 hex for database lookup. */
export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

/** Generate a new API key (`whk_...`) along with its display prefix and SHA-256 hash. */
export function generateApiKey(): { rawKey: string; prefix: string; keyHash: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  const rawKey = `whk_${token}`;
  return {
    rawKey,
    prefix: rawKey.slice(0, 12),
    keyHash: hashApiKey(rawKey),
  };
}

/** Generate a new endpoint signing secret (`whsec_<base64 of 32 bytes>`). */
export function generateEndpointSecret(): string {
  return `whsec_${crypto.randomBytes(32).toString('base64')}`;
}

export {
  MAX_DELIVERY_ATTEMPTS,
  MAX_RETRY_AFTER_MS,
  RETRY_DELAYS_SECONDS,
  computeRetryDelayMs,
  parseRetryAfterMs,
} from './retry.js';

export {
  SqsDeliveryQueue,
  createSqsClient,
  ensureDeliveryQueue,
  type DeliveryQueue,
  type DeliveryQueueMessage,
  type ReceivedQueueMessage,
  type SqsConfig,
} from './sqs.js';

export { decryptSecret, encryptSecret, parseEncryptionKey } from './crypto.js';

export {
  computeWebhookSignatureToken,
  decodeEndpointSecret,
  signWebhookPayload,
  verifyWebhookSignature,
  type VerifyWebhookSignatureInput,
} from './signing.js';

export {
  SsrfBlockedError,
  isBlockedIpAddress,
  resolveSafeEndpointAddress,
  sendSafeWebhookRequest,
  validateEndpointUrl,
  type DnsLookupFn,
  type LookupAddress,
  type SafeWebhookRequestOptions,
  type SafeWebhookResponse,
} from './ssrf.js';

export {
  RedisRateLimiter,
  createRedisClient,
  type IngestionRateLimiter,
  type LoginRateLimiter,
  type RateLimitDecision,
} from './rate-limit.js';

export interface LogFields {
  eventId?: string;
  deliveryId?: string;
  [key: string]: unknown;
}

export interface Logger {
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

/** Create a structured JSON logger that emits one JSON line per entry. */
export function createLogger(service: string): Logger {
  const write = (level: 'info' | 'warn' | 'error', message: string, fields?: LogFields): void => {
    const entry = {
      timestamp: new Date().toISOString(),
      level,
      service,
      message,
      ...fields,
    };
    const stream = level === 'error' ? process.stderr : process.stdout;
    stream.write(`${JSON.stringify(entry)}\n`);
  };

  return {
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
  };
}

interface MetricDefinition {
  name: string;
  help: string;
  type: 'counter' | 'gauge';
  value: number;
}

/** Minimal Prometheus text-format registry for service health and operational metrics. */
export class MetricsRegistry {
  private readonly metrics = new Map<string, MetricDefinition>();

  register(name: string, help: string, type: 'counter' | 'gauge', initial = 0): void {
    this.metrics.set(name, { name, help, type, value: initial });
  }

  inc(name: string, delta = 1): void {
    const metric = this.metrics.get(name);
    if (!metric) {
      throw new Error(`Unknown metric: ${name}`);
    }
    metric.value += delta;
  }

  set(name: string, value: number): void {
    const metric = this.metrics.get(name);
    if (!metric) {
      throw new Error(`Unknown metric: ${name}`);
    }
    metric.value = value;
  }

  format(): string {
    const lines: string[] = [];
    for (const metric of this.metrics.values()) {
      lines.push(`# HELP ${metric.name} ${metric.help}`);
      lines.push(`# TYPE ${metric.name} ${metric.type}`);
      lines.push(`${metric.name} ${metric.value}`);
    }
    return `${lines.join('\n')}\n`;
  }
}

export interface OperationalRouteOptions {
  service: string;
  checkReady: () => Promise<boolean>;
  metrics: MetricsRegistry;
}

function isPrivateOrLoopbackAddress(rawAddress: string | undefined): boolean {
  if (!rawAddress) return false;
  const addr = rawAddress.startsWith('::ffff:') ? rawAddress.slice(7) : rawAddress;
  if (addr === '::1' || addr === '127.0.0.1') return true;
  if (net.isIPv4(addr)) {
    const parts = addr.split('.').map(Number);
    const a = parts[0] ?? -1;
    const b = parts[1] ?? -1;
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const normalized = addr.toLowerCase();
  return (
    normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe80:')
  );
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.statusCode = statusCode;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(json);
}

/**
 * Handle `/healthz`, `/readyz`, and private `/metrics` on Node HTTP responses.
 * Returns true if the request matched an operational route.
 */
export async function tryHandleOperationalRoute(
  req: IncomingMessage,
  res: ServerResponse,
  options: OperationalRouteOptions,
): Promise<boolean> {
  if (req.method !== 'GET') {
    return false;
  }

  const pathname = (req.url ?? '/').split('?')[0];

  if (pathname === '/healthz') {
    writeJson(res, 200, { status: 'ok', service: options.service });
    return true;
  }

  if (pathname === '/readyz') {
    const ready = await options.checkReady();
    writeJson(res, ready ? 200 : 503, {
      status: ready ? 'ready' : 'not_ready',
      service: options.service,
    });
    return true;
  }

  if (pathname === '/metrics') {
    const proxied = req.headers['x-forwarded-for'] !== undefined;
    if (proxied || !isPrivateOrLoopbackAddress(req.socket.remoteAddress)) {
      writeJson(res, 403, errorBody('forbidden', 'Metrics endpoint is private'));
      return true;
    }
    res.statusCode = 200;
    res.setHeader('content-type', 'text/plain; version=0.0.4; charset=utf-8');
    res.end(options.metrics.format());
    return true;
  }

  return false;
}

/** Create a lightweight HTTP server exposing `/healthz`, `/readyz`, and private `/metrics`. */
export function createOperationalServer(options: OperationalRouteOptions): Server {
  return http.createServer((req, res) => {
    void tryHandleOperationalRoute(req, res, options)
      .then((handled) => {
        if (!handled) {
          writeJson(res, 404, errorBody('not_found', 'Route not found'));
        }
      })
      .catch(() => {
        writeJson(res, 500, errorBody('internal_error', 'Unexpected error'));
      });
  });
}
