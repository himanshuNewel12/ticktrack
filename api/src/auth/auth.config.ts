import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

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

/**
 * Tokens issued by backend share the signing secret but carry no session or password
 * fingerprint, so they cannot be revoked here (finding R-03). They are refused unless
 * ACCEPT_BACKEND_TOKENS=true; the TickTrack app only uses tokens issued by this service.
 */
export function acceptBackendTokens(): boolean {
  return (process.env.ACCEPT_BACKEND_TOKENS ?? '').trim().toLowerCase() === 'true';
}

/** Access-token lifetime. Short by default; set JWT_EXPIRES_IN to override (finding F-08). */
export function accessTokenTtl(): string {
  return process.env.JWT_EXPIRES_IN?.trim() || '1h';
}

export function refreshTokenTtl(): string {
  return process.env.REFRESH_TOKEN_EXPIRES_IN?.trim() || '7d';
}

function positiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/**
 * Hard end of a session, counted from sign-in (finding T-02). Refresh never moves a
 * session past it; the user then signs in again. SESSION_MAX_AGE_DAYS, default 30.
 */
export function sessionMaxAgeMs(): number {
  return positiveInt('SESSION_MAX_AGE_DAYS', 30) * 24 * 60 * 60 * 1000;
}

/** Refresh-token lifetime in milliseconds, as the token library reads REFRESH_TOKEN_EXPIRES_IN. */
export function refreshTokenTtlMs(): number {
  const signer = new JwtService({ secret: 'lifetime-probe' });
  const probe = signer.decode(signer.sign({}, { expiresIn: refreshTokenTtl() as any })) as { iat: number; exp: number };
  return (probe.exp - probe.iat) * 1000;
}

/**
 * Session settings (finding U-01): a session must be able to outlive one refresh token,
 * otherwise every refresh token would be cut short. Stops start-up when it cannot.
 */
export function assertSessionSettings() {
  if (sessionMaxAgeMs() < refreshTokenTtlMs()) {
    throw new Error(
      `Refusing to start: SESSION_MAX_AGE_DAYS (${sessionMaxAgeMs() / 86_400_000} days) is shorter than ` +
        `REFRESH_TOKEN_EXPIRES_IN (${refreshTokenTtl()}); raise SESSION_MAX_AGE_DAYS or shorten the refresh-token lifetime`,
    );
  }
}

/**
 * Sessions a user may hold at once (finding T-02); signing in beyond it ends the oldest.
 * SESSION_MAX_PER_USER, default 10.
 */
export function maxSessionsPerUser(): number {
  return positiveInt('SESSION_MAX_PER_USER', 10);
}

/**
 * Signing-secret checks (finding N-06). Missing secrets always stop start-up. In
 * production, secrets shorter than 32 characters or identical to each other also stop
 * start-up; elsewhere they only log a warning so local development keeps working.
 */
export function assertAuthSecrets(logger = new Logger('AuthConfig')) {
  const problems: string[] = [];
  for (const name of ['JWT_SECRET', 'REFRESH_TOKEN_SECRET']) {
    const value = process.env[name] ?? '';
    if (!value) throw new Error(`${name} must be set`);
    if (value.length < MIN_SECRET_LENGTH) {
      problems.push(`${name} is shorter than ${MIN_SECRET_LENGTH} characters; use a long random value`);
    }
  }
  if (process.env.JWT_SECRET === process.env.REFRESH_TOKEN_SECRET) {
    problems.push('JWT_SECRET and REFRESH_TOKEN_SECRET are identical; use different values');
  }
  if (problems.length === 0) return;
  if (process.env.NODE_ENV === 'production') {
    throw new Error(`Refusing to start: ${problems.join('; ')}`);
  }
  problems.forEach((p) => logger.warn(p));
}
