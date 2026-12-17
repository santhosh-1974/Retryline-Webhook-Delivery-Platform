import { describe, expect, it } from 'vitest';
import { parseEnvConfig } from './index.js';

describe('parseEnvConfig', () => {
  it('uses Retryline and secure defaults when optional env vars are omitted', () => {
    const config = parseEnvConfig({});
    expect(config.APP_NAME).toBe('Retryline');
    expect(config.NODE_ENV).toBe('development');
    expect(config.COOKIE_SECURE).toBe(true);
    expect(config.ALLOW_INSECURE_TARGETS).toBe(false);
    expect(config.INGESTION_API_PORT).toBe(3001);
  });

  it('allows COOKIE_SECURE=false and ALLOW_INSECURE_TARGETS=true in development and test', () => {
    const devConfig = parseEnvConfig({
      NODE_ENV: 'development',
      COOKIE_SECURE: 'false',
      ALLOW_INSECURE_TARGETS: 'true',
    });
    expect(devConfig.COOKIE_SECURE).toBe(false);
    expect(devConfig.ALLOW_INSECURE_TARGETS).toBe(true);
  });

  it('refuses COOKIE_SECURE=false in production', () => {
    expect(() =>
      parseEnvConfig({
        NODE_ENV: 'production',
        COOKIE_SECURE: 'false',
      }),
    ).toThrow(/COOKIE_SECURE/);
  });

  it('refuses ALLOW_INSECURE_TARGETS=true in production', () => {
    expect(() =>
      parseEnvConfig({
        NODE_ENV: 'production',
        ALLOW_INSECURE_TARGETS: 'true',
      }),
    ).toThrow(/ALLOW_INSECURE_TARGETS/);
  });
});
