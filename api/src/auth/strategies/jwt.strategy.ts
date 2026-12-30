import { ExtractJwt, Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { Request } from 'express';
import { ActiveUserService } from '../active-user.service';
import { TokenRevocationService } from '../token-revocation.service';
import { acceptBackendTokens, authCookiesEnabled, JWT_ALGORITHM, JWT_ISSUER } from '../auth.config';
import { SessionService } from '../session.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function cookieExtractor(request: Request): string | null {
  if (!authCookiesEnabled()) return null;
  return request?.cookies?.['access_token'] ?? null;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly activeUsers: ActiveUserService,
    private readonly revocation: TokenRevocationService,
    private readonly sessions: SessionService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        ExtractJwt.fromAuthHeaderAsBearerToken(),
        cookieExtractor,
      ]),
      ignoreExpiration: false,
      secretOrKey: process.env.JWT_SECRET as string,
      algorithms: [JWT_ALGORITHM],
      passReqToCallback: true,
    });
  }

  async validate(request: Request, payload: any) {
    // CSRF guard for cookie sessions: a state-changing request authenticated only by the
    // cookie must carry a custom header, which a cross-site form or image cannot set.
    const usedBearer = /^Bearer\s/i.test(request.headers?.authorization ?? '');
    if (!usedBearer && !SAFE_METHODS.has(request.method) && !request.headers['x-requested-with']) {
      throw new UnauthorizedException();
    }

    // Only tokens issued by this service, bound to a session and a password, are accepted
    // (finding R-03). Tokens from backend (same secret, no session) or from builds before
    // 2026-12-17 are refused unless ACCEPT_BACKEND_TOKENS=true; their users sign in again.
    const ours = payload?.iss === JWT_ISSUER && typeof payload?.sid === 'string' && typeof payload?.pwv === 'string';
    if (!ours && (!acceptBackendTokens() || (payload?.iss && payload.iss !== JWT_ISSUER))) {
      throw new UnauthorizedException();
    }
    if (!payload?.sub || this.revocation.isRevoked(payload)) throw new UnauthorizedException();

    // A refresh token is never an access token, even if both secrets were set equal (N-06).
    if (payload.typ === 'refresh') throw new UnauthorizedException();

    // The login lock-out is deliberately not checked here: it blocks password logins only,
    // so it cannot be used to sign someone out (finding N-01).
    const user = await this.activeUsers.get(payload.sub);
    if (!user || !user.isActive) throw new UnauthorizedException();

    // The session must still exist in the database: logout, "sign out everywhere" and
    // password resets delete it, on every instance and across restarts (finding R-03).
    if (ours && !(await this.sessions.isActive(payload.sid, payload.sub))) {
      throw new UnauthorizedException();
    }

    // Tokens issued here carry a password fingerprint; a password change anywhere (this
    // service or backend) invalidates them (finding N-06).
    if (payload.pwv !== undefined && payload.pwv !== user.passwordFingerprint) {
      throw new UnauthorizedException();
    }

    return {
      id: user.id,
      userId: user.id,
      email: user.email,
      role: user.role,
      permissions: user.permissions,
      jti: payload.jti,
      exp: payload.exp,
      sid: payload.sid,
    };
  }
}
