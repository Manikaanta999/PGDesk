import type { NextFunction, Request, Response } from 'express';
import { SESSION_COOKIE_NAME } from '../lib/authRoles.ts';

function parseOriginList(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  const parts = raw
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const valid: string[] = [];
  for (const part of parts) {
    try {
      const url = new URL(part);
      if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.hostname.includes('*')) {
        valid.push(url.origin);
      }
    } catch {
      // Ignore malformed origin entries
    }
  }
  return Array.from(new Set(valid));
}

function normalizeOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null') return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function createSecurityHeadersMiddleware(env: NodeJS.ProcessEnv = process.env) {
  const allowedAncestors = parseOriginList(env.ALLOWED_FRAME_ANCESTORS);

  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    if (allowedAncestors.length > 0) {
      res.setHeader(
        'Content-Security-Policy',
        `frame-ancestors 'self' ${allowedAncestors.join(' ')}`
      );
    } else {
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    }

    const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      ?.trim()
      .toLowerCase();
    const isHttps = req.secure || forwardedProto === 'https';
    if (env.NODE_ENV === 'production' && isHttps) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    next();
  };
}

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function isExemptCsrfPath(req: Request): boolean {
  const reqPath = (req.path || '').split('?')[0];
  const originalPath = (req.originalUrl || '').split('?')[0];
  return (
    reqPath === '/webhooks' ||
    reqPath.startsWith('/webhooks/') ||
    reqPath === '/cron' ||
    reqPath.startsWith('/cron/') ||
    originalPath === '/api/webhooks' ||
    originalPath.startsWith('/api/webhooks/') ||
    originalPath === '/api/cron' ||
    originalPath.startsWith('/api/cron/')
  );
}

function hasSessionCookie(req: Request): boolean {
  const parsedCookie = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof parsedCookie === 'string' && parsedCookie.trim().length > 0) {
    return true;
  }
  const rawCookieHeader = req.headers.cookie;
  if (!rawCookieHeader) return false;
  return rawCookieHeader
    .split(';')
    .some((part) => part.trim().startsWith(`${SESSION_COOKIE_NAME}=`) && part.trim().length > `${SESSION_COOKIE_NAME}=`.length);
}

export function createCsrfOriginGuard(env: NodeJS.ProcessEnv = process.env) {
  const configuredAllowedOrigins = [
    ...parseOriginList(env.CSRF_ALLOWED_ORIGINS),
    ...parseOriginList(env.ALLOWED_FRAME_ANCESTORS),
    ...(normalizeOrigin(env.APP_URL) ? [normalizeOrigin(env.APP_URL)!] : []),
  ];

  return (req: Request, res: Response, next: NextFunction) => {
    if (SAFE_HTTP_METHODS.has(req.method.toUpperCase())) {
      return next();
    }

    if (isExemptCsrfPath(req)) {
      return next();
    }

    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && /^Bearer\s+\S/i.test(authHeader)) {
      return next();
    }

    if (!hasSessionCookie(req)) {
      return next();
    }

    const rawOrigin = req.get('origin');
    let candidateOrigin = normalizeOrigin(rawOrigin);
    if (!candidateOrigin && rawOrigin === undefined) {
      const rawReferer = req.get('referer');
      candidateOrigin = normalizeOrigin(rawReferer);
    }

    if (!candidateOrigin) {
      return res.status(403).json({
        code: 'CSRF_VALIDATION_FAILED',
        error: 'Invalid or missing request origin',
      });
    }

    const allowedOrigins = new Set<string>(configuredAllowedOrigins);
    const host = req.get('host');
    const proto = req.protocol || 'http';
    if (host) {
      const requestOrigin = normalizeOrigin(`${proto}://${host}`);
      if (requestOrigin) {
        allowedOrigins.add(requestOrigin);
      }
    }

    if (allowedOrigins.has(candidateOrigin)) {
      return next();
    }

    return res.status(403).json({
      code: 'CSRF_VALIDATION_FAILED',
      error: 'Cross-site request blocked',
    });
  };
}
