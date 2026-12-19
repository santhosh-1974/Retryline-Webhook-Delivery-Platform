import crypto from 'node:crypto';
import { hash, verify, type Algorithm } from '@node-rs/argon2';
import type { NextFunction, Request, Response } from 'express';
import { errorBody } from '@retryline/shared';

export const SESSION_COOKIE_NAME = 'retryline_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ARGON2ID_ALGORITHM = 2 as Algorithm;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, { algorithm: ARGON2ID_ALGORITHM });
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

export function createSessionToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  return { rawToken, tokenHash: hashSessionToken(rawToken) };
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export function setSessionCookie(res: Response, rawToken: string, cookieSecure: boolean): void {
  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_MS,
  });
}

export function clearSessionCookie(res: Response, cookieSecure: boolean): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: cookieSecure,
    sameSite: 'lax',
    path: '/',
  });
}

/**
 * Enforce same-origin checks on state-changing requests (`POST`, `PATCH`, `PUT`, `DELETE`).
 * When `Origin` is present, verify it matches `allowedOrigin` (if set) or the request `Host`.
 */
export function createOriginCheckMiddleware(allowedOrigin?: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }

    const originHeader = req.header('origin');
    if (!originHeader) {
      next();
      return;
    }

    let originUrl: URL;
    try {
      originUrl = new URL(originHeader);
    } catch {
      res.status(403).json(errorBody('invalid_origin', 'Invalid Origin header'));
      return;
    }

    if (allowedOrigin) {
      if (originUrl.origin !== allowedOrigin) {
        res.status(403).json(errorBody('invalid_origin', 'Cross-origin request blocked'));
        return;
      }
      next();
      return;
    }

    const host = req.header('host');
    if (!host || originUrl.host !== host) {
      res.status(403).json(errorBody('invalid_origin', 'Cross-origin request blocked'));
      return;
    }

    next();
  };
}
