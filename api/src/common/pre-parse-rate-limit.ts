import type { NextFunction, Request, Response } from 'express';
import { rateLimitIdentity } from './rate-limit-identity';
import { recordThrottled } from './throttle-log';

/**
 * Request limit that runs BEFORE body parsing (findings N-02, R-01). The Nest throttler
 * runs after parsing, so a malformed or oversized body would otherwise skip it. Coarse
 * flood protection belongs at the reverse proxy (nginx limit_req, see DEPLOY.md); this is
 * the backstop inside the app.
 *
 * - Signed-in requests (valid Bearer token) are counted per user:
 *   PRE_PARSE_RATE_LIMIT_PER_USER_PER_MIN, default 240.
 * - Other requests (login, refresh, crash reports, bad tokens) are counted per client
 *   address: PRE_PARSE_RATE_LIMIT_PER_MIN, default 300. Size it for the largest office or
 *   gateway, because everyone behind one address shares it.
 * - The health check has its own small per-address limit (60/min) and never accepts a
 *   request body.
 * Both defaults sit above the Nest throttler (100/min), so ordinary traffic only meets that.
 */
const WINDOW_MS = 60_000;
const MAX_TRACKED = 50_000;
const HEALTH = /^\/api\/v\d+(\/health)?\/?$/i;
const HEALTH_LIMIT = 60;

function envLimit(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function preParseRateLimitPerMinute(): number {
  return envLimit('PRE_PARSE_RATE_LIMIT_PER_MIN', 300);
}

export function preParseRateLimitPerUserPerMinute(): number {
  return envLimit('PRE_PARSE_RATE_LIMIT_PER_USER_PER_MIN', 240);
}

function hasBody(req: Request): boolean {
  const length = Number(req.headers['content-length'] ?? 0);
  return length > 0 || req.headers['transfer-encoding'] !== undefined;
}

export function createPreParseRateLimit(
  addressLimit = preParseRateLimitPerMinute(),
  userLimit = preParseRateLimitPerUserPerMinute(),
) {
  const hits = new Map<string, { count: number; start: number }>();

  return function preParseRateLimit(req: Request, res: Response, next: NextFunction) {
    const isHealth = HEALTH.test(req.path);
    if (isHealth && hasBody(req)) {
      res.status(400).json({ statusCode: 400, message: 'The health check takes no request body' });
      return;
    }

    const identity = isHealth ? `health:${req.ip ?? 'unknown'}` : rateLimitIdentity(req);
    const limit = isHealth ? HEALTH_LIMIT : identity.startsWith('user:') ? userLimit : addressLimit;

    const now = Date.now();
    let entry = hits.get(identity);
    if (!entry || now - entry.start >= WINDOW_MS) {
      if (!entry && hits.size >= MAX_TRACKED) hits.clear();
      entry = { count: 0, start: now };
      hits.set(identity, entry);
    }
    entry.count += 1;

    if (entry.count > limit) {
      recordThrottled(identity, 'pre-parse', req.path);
      const retryAfter = Math.max(1, Math.ceil((entry.start + WINDOW_MS - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ statusCode: 429, message: 'Too many requests' });
      return;
    }
    next();
  };
}
