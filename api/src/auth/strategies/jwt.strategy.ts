import { ExtractJwt, Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { Request } from 'express';
import { ActiveUserService } from '../active-user.service';
import { TokenRevocationService } from '../token-revocation.service';
import { isLoginLocked } from '../lockout';
import { authCookiesEnabled, JWT_ALGORITHM, JWT_ISSUER } from '../auth.config';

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

    // Tokens minted by this service carry our issuer; tokens without one (older tokens or
    // ones from the backend, which shares the secret) are still accepted, but a token that
    // names a different issuer is not.
    if (payload?.iss && payload.iss !== JWT_ISSUER) throw new UnauthorizedException();
    if (!payload?.sub || this.revocation.isRevoked(payload)) throw new UnauthorizedException();

    const user = await this.activeUsers.get(payload.sub);
    if (!user || !user.isActive || isLoginLocked(user)) throw new UnauthorizedException();

    return {
      id: user.id,
      userId: user.id,
      email: user.email,
      role: user.role,
      permissions: user.permissions,
      jti: payload.jti,
      exp: payload.exp,
    };
  }
}
