import { JwtService } from '@nestjs/jwt';
import { JWT_ALGORITHM } from '../auth/auth.config';

/**
 * Who a request is counted against for rate limiting (finding R-01). A request with a
 * valid Bearer access token is counted per user, so staff behind one office, VPN or
 * carrier address do not share an allowance. Anything else (login, refresh, crash
 * reports, bad or missing tokens) is counted per client address.
 *
 * Only the signature and expiry are checked here, which is a single HMAC; whether the
 * user is still active is checked later by the auth guard as before.
 */
const IDENTITY = Symbol('rateLimitIdentity');
const THROTTLER_IDENTITY = Symbol('throttlerIdentity');
const verifiers = new Map<string, JwtService>();

function jwt(secretName: 'JWT_SECRET' | 'REFRESH_TOKEN_SECRET'): JwtService | null {
  const secret = process.env[secretName] ?? '';
  if (!secret) return null;
  let verifier = verifiers.get(secret);
  if (!verifier) {
    if (verifiers.size >= 4) verifiers.clear();
    verifier = new JwtService({ secret, verifyOptions: { algorithms: [JWT_ALGORITHM] } });
    verifiers.set(secret, verifier);
  }
  return verifier;
}

export function rateLimitIdentity(req: any): string {
  if (req[IDENTITY]) return req[IDENTITY];
  let identity = `ip:${req.ip ?? 'unknown'}`;
  const header: string = req.headers?.authorization ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  const verify = match ? jwt('JWT_SECRET') : null;
  if (match && verify) {
    try {
      const payload: any = verify.verify(match[1]);
      if (payload?.sub && payload.typ !== 'refresh') identity = `user:${payload.sub}`;
    } catch {
      // invalid or expired token: counted per address
    }
  }
  req[IDENTITY] = identity;
  return identity;
}

const REFRESH_PATH = /^\/api\/v\d+\/auth\/refresh\/?$/i;

/**
 * Identity used by the request throttler, which runs after the body is parsed. A token
 * refresh with a valid refresh token is counted per session, so devices behind one
 * address do not share the refresh allowance (finding T-01); everything else is counted
 * as in rateLimitIdentity. Login stays per address: it is the request password guessing
 * would use.
 */
export function throttlerIdentity(req: any): string {
  if (req[THROTTLER_IDENTITY]) return req[THROTTLER_IDENTITY];
  let identity: string | null = null;
  const path = String(req.originalUrl ?? req.url ?? '').split('?')[0];
  if (REFRESH_PATH.test(path)) {
    const token = req.body?.refresh_token ?? req.cookies?.refresh_token;
    const verify = typeof token === 'string' && token.length > 0 ? jwt('REFRESH_TOKEN_SECRET') : null;
    if (verify) {
      try {
        const payload: any = verify.verify(token);
        if (payload?.typ === 'refresh' && typeof payload.sub === 'string') {
          identity = typeof payload.sid === 'string' ? `session:${payload.sid}` : `refresh:${payload.sub}`;
        }
      } catch {
        // invalid or expired refresh token: counted per address
      }
    }
  }
  identity ??= rateLimitIdentity(req);
  req[THROTTLER_IDENTITY] = identity;
  return identity;
}
