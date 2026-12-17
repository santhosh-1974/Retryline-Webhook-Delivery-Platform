import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export class SsrfBlockedError extends Error {
  readonly code = 'SSRF_BLOCKED';

  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

export interface LookupAddress {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<LookupAddress[]>;

const defaultLookup: DnsLookupFn = async (hostname: string) =>
  dns.lookup(hostname, { all: true, verbatim: true });

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

function inCidr4(ipInt: number, base: string, prefixLen: number): boolean {
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (ipv4ToInt(base) & mask);
}

function expandIpv6(ip: string): number[] | null {
  const zoneIdx = ip.indexOf('%');
  const clean = zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip;
  const halves = clean.split('::');
  if (halves.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const words: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.includes('.')) {
        if (i !== tokens.length - 1 || !net.isIPv4(token)) return null;
        const n = ipv4ToInt(token);
        words.push((n >>> 16) & 0xffff, n & 0xffff);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null;
        words.push(parseInt(token, 16));
      }
    }
    return words;
  };

  if (halves.length === 1) {
    const words = parsePart(halves[0]!);
    return words && words.length === 8 ? words : null;
  }

  const left = parsePart(halves[0]!);
  const right = parsePart(halves[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/**
 * Check whether an IPv4 or IPv6 address belongs to a private, loopback,
 * link-local, multicast, or otherwise reserved range.
 */
export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim();
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    return (
      inCidr4(n, '0.0.0.0', 8) ||
      inCidr4(n, '10.0.0.0', 8) ||
      inCidr4(n, '100.64.0.0', 10) ||
      inCidr4(n, '127.0.0.0', 8) ||
      inCidr4(n, '169.254.0.0', 16) ||
      inCidr4(n, '172.16.0.0', 12) ||
      inCidr4(n, '192.0.0.0', 24) ||
      inCidr4(n, '192.0.2.0', 24) ||
      inCidr4(n, '192.88.99.0', 24) ||
      inCidr4(n, '192.168.0.0', 16) ||
      inCidr4(n, '198.18.0.0', 15) ||
      inCidr4(n, '198.51.100.0', 24) ||
      inCidr4(n, '203.0.113.0', 24) ||
      inCidr4(n, '224.0.0.0', 4) ||
      inCidr4(n, '240.0.0.0', 4)
    );
  }

  if (net.isIPv6(ip)) {
    const words = expandIpv6(ip);
    if (!words) return true;

    // ::ffff:0:0/96 IPv4-mapped IPv6
    if (
      words[0] === 0 &&
      words[1] === 0 &&
      words[2] === 0 &&
      words[3] === 0 &&
      words[4] === 0 &&
      words[5] === 0xffff
    ) {
      const v4 = `${words[6]! >>> 8}.${words[6]! & 0xff}.${words[7]! >>> 8}.${words[7]! & 0xff}`;
      return isBlockedIpAddress(v4);
    }

    const isUnspecified = words.every((w) => w === 0);
    const isLoopback = words.slice(0, 7).every((w) => w === 0) && words[7] === 1;
    if (isUnspecified || isLoopback) return true;

    const first = words[0]!;
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (first === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) return true; // 100::/64 discard
    if (first === 0x2001 && words[1] === 0x0db8) return true; // 2001:db8::/32 documentation
    if (first === 0x2001 && words[1] === 0x0000) return true; // 2001::/32 Teredo
    if (first === 0x2002) return true; // 2002::/16 6to4
    if (first === 0x0064 && words[1] === 0xff9b) return true; // 64:ff9b::/96 NAT64

    return false;
  }

  return true;
}

/** Validate an endpoint URL against HTTPS/port/credential/IP SSRF rules. */
export function validateEndpointUrl(rawUrl: string, allowInsecureTargets = false): URL {
  if (!rawUrl || rawUrl.length > 2048) {
    throw new SsrfBlockedError('URL must be between 1 and 2048 characters');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError('Invalid URL');
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new SsrfBlockedError('Credentials are not allowed in endpoint URLs');
  }

  if (!allowInsecureTargets) {
    if (parsed.protocol !== 'https:') {
      throw new SsrfBlockedError('Endpoint URL must use HTTPS');
    }
    if (parsed.port !== '' && parsed.port !== '443') {
      throw new SsrfBlockedError('Endpoint URL must use port 443');
    }
    const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');
    if (bareHost.toLowerCase() === 'localhost' || bareHost.toLowerCase().endsWith('.localhost')) {
      throw new SsrfBlockedError('Localhost addresses are blocked');
    }
    if (net.isIP(bareHost) !== 0 && isBlockedIpAddress(bareHost)) {
      throw new SsrfBlockedError(`Blocked IP address: ${bareHost}`);
    }
  } else if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SsrfBlockedError('Endpoint URL must use HTTP or HTTPS');
  }

  return parsed;
}

/**
 * Resolve DNS for an endpoint hostname at send time and reject if any resolved address
 * is private, loopback, link-local, or reserved (unless `allowInsecureTargets` is enabled).
 */
export async function resolveSafeEndpointAddress(
  hostname: string,
  allowInsecureTargets = false,
  lookupFn: DnsLookupFn = defaultLookup,
): Promise<LookupAddress> {
  const bareHost = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(bareHost) !== 0) {
    if (!allowInsecureTargets && isBlockedIpAddress(bareHost)) {
      throw new SsrfBlockedError(`Blocked IP address: ${bareHost}`);
    }
    return { address: bareHost, family: net.isIPv6(bareHost) ? 6 : 4 };
  }

  const addresses = await lookupFn(bareHost);
  if (addresses.length === 0) {
    throw new SsrfBlockedError(`DNS lookup returned no addresses for ${bareHost}`);
  }

  if (!allowInsecureTargets) {
    for (const entry of addresses) {
      if (isBlockedIpAddress(entry.address)) {
        throw new SsrfBlockedError(`DNS resolved to blocked IP address: ${entry.address}`);
      }
    }
  }

  return addresses[0]!;
}

export interface SafeWebhookRequestOptions {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs?: number;
  maxResponseChars?: number;
  allowInsecureTargets?: boolean;
  lookupFn?: DnsLookupFn;
}

export interface SafeWebhookResponse {
  statusCode: number;
  retryAfterHeader: string | null;
  responseExcerpt: string;
}

/**
 * Perform a single HTTP/HTTPS POST directly to the DNS-checked IP while preserving
 * `Host` and TLS `servername` (SNI) and disabling automatic redirect following.
 */
export async function sendSafeWebhookRequest(
  options: SafeWebhookRequestOptions,
): Promise<SafeWebhookResponse> {
  const allowInsecure = options.allowInsecureTargets ?? false;
  const parsed = validateEndpointUrl(options.url, allowInsecure);
  const resolved = await resolveSafeEndpointAddress(
    parsed.hostname,
    allowInsecure,
    options.lookupFn,
  );

  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxChars = options.maxResponseChars ?? 4096;
  const isHttps = parsed.protocol === 'https:';
  const port = parsed.port ? Number(parsed.port) : isHttps ? 443 : 80;
  const path = `${parsed.pathname}${parsed.search}`;

  return new Promise<SafeWebhookResponse>((resolve, reject) => {
    const requestOptions: https.RequestOptions = {
      host: resolved.address,
      port,
      method: 'POST',
      path,
      timeout: timeoutMs,
      headers: {
        ...options.headers,
        Host: parsed.host,
        'Content-Length': Buffer.byteLength(options.body, 'utf8').toString(),
      },
      ...(isHttps ? { servername: parsed.hostname.replace(/^\[|\]$/g, '') } : {}),
    };

    const transport = isHttps ? https : http;
    const req = transport.request(requestOptions, (res) => {
      let excerpt = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        if (excerpt.length < maxChars) {
          excerpt += chunk.slice(0, maxChars - excerpt.length);
        }
      });
      res.on('end', () => {
        const rawRetryAfter = res.headers['retry-after'];
        const retryAfterHeader = Array.isArray(rawRetryAfter)
          ? (rawRetryAfter[0] ?? null)
          : (rawRetryAfter ?? null);
        resolve({
          statusCode: res.statusCode ?? 0,
          retryAfterHeader,
          responseExcerpt: excerpt,
        });
      });
      res.on('error', reject);
    });

    req.on('timeout', () => {
      const err = new Error('Webhook request timed out') as Error & { code?: string };
      err.code = 'ETIMEDOUT';
      req.destroy(err);
    });
    req.on('error', reject);
    req.write(options.body, 'utf8');
    req.end();
  });
}
