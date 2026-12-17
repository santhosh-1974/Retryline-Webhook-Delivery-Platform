import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  RedisRateLimiter,
  SsrfBlockedError,
  createRedisClient,
  decryptSecret,
  encryptSecret,
  generateEndpointSecret,
  isBlockedIpAddress,
  parseEncryptionKey,
  resolveSafeEndpointAddress,
  signWebhookPayload,
  validateEndpointUrl,
  verifyWebhookSignature,
} from './index.js';

describe('Phase 3 security primitives', () => {
  it('encrypts and decrypts endpoint secrets with AES-256-GCM and rejects tampering', () => {
    const keyHex = crypto.randomBytes(32).toString('hex');
    const key = parseEncryptionKey(keyHex);
    const secret = generateEndpointSecret();

    const encrypted = encryptSecret(secret, key);
    expect(decryptSecret(encrypted, key)).toBe(secret);

    const tampered = Buffer.from(encrypted);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
    expect(() => decryptSecret(tampered, key)).toThrow();
  });

  it('signs and verifies webhooks including dual-secret rotation and 5-minute replay window', () => {
    const oldSecret = generateEndpointSecret();
    const newSecret = generateEndpointSecret();
    const body =
      '{"id":"evt_1","type":"order.paid","createdAt":"2026-01-01T00:00:00.000Z","data":{"ok":true}}';
    const ts = 1_700_000_000;

    const sigHeader = signWebhookPayload('evt_1', ts, body, [newSecret, oldSecret]);
    expect(sigHeader.split(' ')).toHaveLength(2);

    const headers = {
      'webhook-id': 'evt_1',
      'webhook-timestamp': String(ts),
      'webhook-signature': sigHeader,
    };

    expect(
      verifyWebhookSignature({ headers, rawBody: body, secrets: [newSecret], nowSeconds: ts + 10 }),
    ).toBe(true);
    expect(
      verifyWebhookSignature({ headers, rawBody: body, secrets: [oldSecret], nowSeconds: ts + 10 }),
    ).toBe(true);
    expect(
      verifyWebhookSignature({
        headers,
        rawBody: `${body} `,
        secrets: [newSecret],
        nowSeconds: ts + 10,
      }),
    ).toBe(false);
    expect(
      verifyWebhookSignature({
        headers,
        rawBody: body,
        secrets: [newSecret],
        nowSeconds: ts + 301,
      }),
    ).toBe(false);
  });

  it('blocks private, loopback, link-local, metadata, and DNS-rebinding SSRF targets', async () => {
    expect(() => validateEndpointUrl('http://example.com/hook', false)).toThrow(SsrfBlockedError);
    expect(() => validateEndpointUrl('https://example.com:8443/hook', false)).toThrow(
      SsrfBlockedError,
    );
    expect(() => validateEndpointUrl('https://user:pass@example.com/hook', false)).toThrow(
      SsrfBlockedError,
    );
    expect(() => validateEndpointUrl('https://localhost/hook', false)).toThrow(SsrfBlockedError);
    expect(() => validateEndpointUrl('https://169.254.169.254/latest/meta-data', false)).toThrow(
      SsrfBlockedError,
    );

    expect(validateEndpointUrl('https://hooks.example.com/webhook', false).hostname).toBe(
      'hooks.example.com',
    );

    for (const ip of [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.5.4',
      '192.168.1.10',
      '169.254.169.254',
      '100.64.0.1',
      '::1',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
    ]) {
      expect(isBlockedIpAddress(ip)).toBe(true);
    }

    expect(isBlockedIpAddress('93.184.216.34')).toBe(false);
    expect(isBlockedIpAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);

    await expect(
      resolveSafeEndpointAddress('evil.example.com', false, async () => [
        { address: '169.254.169.254', family: 4 },
      ]),
    ).rejects.toThrow(SsrfBlockedError);

    await expect(
      resolveSafeEndpointAddress('dual.example.com', false, async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.8', family: 4 },
      ]),
    ).rejects.toThrow(SsrfBlockedError);

    const safe = await resolveSafeEndpointAddress('good.example.com', false, async () => [
      { address: '93.184.216.34', family: 4 },
    ]);
    expect(safe.address).toBe('93.184.216.34');
  });

  if (process.env.REDIS_URL) {
    it('enforces ingestion (100/s) and login (5/min) rate limits in Redis', async () => {
      const redis = createRedisClient(process.env.REDIS_URL!);
      const limiter = new RedisRateLimiter(redis);
      const appId = `app_rl_${Date.now()}`;
      const ip = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
      const email = `rl-${Date.now()}@example.com`;

      try {
        for (let i = 0; i < 5; i++) {
          const decision = await limiter.checkIngestionLimit(appId, 5);
          expect(decision.allowed).toBe(true);
        }
        const blockedIngest = await limiter.checkIngestionLimit(appId, 5);
        expect(blockedIngest.allowed).toBe(false);
        expect(blockedIngest.retryAfterSeconds).toBeGreaterThanOrEqual(1);

        for (let i = 0; i < 5; i++) {
          const loginOk = await limiter.checkLoginLimit(ip, email, 5);
          expect(loginOk.allowed).toBe(true);
        }
        const blockedLogin = await limiter.checkLoginLimit(ip, email, 5);
        expect(blockedLogin.allowed).toBe(false);
      } finally {
        await redis.quit();
      }
    });
  }
});
