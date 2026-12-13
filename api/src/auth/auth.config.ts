import { Logger } from '@nestjs/common';

export const JWT_ALGORITHM = 'HS256' as const;
export const JWT_ISSUER = 'ticktrack-application-api';
const MIN_SECRET_LENGTH = 32;

/**
 * Cookies are only needed by browser clients; the TickTrack app sends a Bearer token.
 * Off unless AUTH_COOKIES_ENABLED=true (finding F-07).
 */
export function authCookiesEnabled(): boolean {
  return (process.env.AUTH_COOKIES_ENABLED ?? '').trim().toLowerCase() === 'true';
}

/** Access-token lifetime. Short by default; set JWT_EXPIRES_IN to override (finding F-08). */
export function accessTokenTtl(): string {
  return process.env.JWT_EXPIRES_IN?.trim() || '1h';
}

export function refreshTokenTtl(): string {
  return process.env.REFRESH_TOKEN_EXPIRES_IN?.trim() || '7d';
}

/** Refuses to start without signing secrets; warns when they are too short to be safe. */
export function assertAuthSecrets(logger = new Logger('AuthConfig')) {
  for (const name of ['JWT_SECRET', 'REFRESH_TOKEN_SECRET']) {
    const value = process.env[name] ?? '';
    if (!value) throw new Error(`${name} must be set`);
    if (value.length < MIN_SECRET_LENGTH) {
      logger.warn(`${name} is shorter than ${MIN_SECRET_LENGTH} characters; use a long random value`);
    }
  }
  if (process.env.JWT_SECRET === process.env.REFRESH_TOKEN_SECRET) {
    logger.warn('JWT_SECRET and REFRESH_TOKEN_SECRET are identical; use different values');
  }
}
