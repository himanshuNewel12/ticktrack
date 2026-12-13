import { Injectable } from '@nestjs/common';

/**
 * Access-token revocation for this process (finding F-08).
 *
 * - `revoke(jti, exp)` blocks one token until it would have expired anyway (logout).
 * - `revokeAllForUser(userId)` blocks every token issued to a user before now.
 *
 * Kept in memory because the shared schema is owned by the backend and has no column for
 * it. Entries are lost on restart and are not shared between instances, so short access
 * token lifetimes (JWT_EXPIRES_IN) remain the main control; this closes the gap for the
 * common single-instance deployment. The user record is also re-checked on every request
 * (see JwtStrategy), so deactivated or locked users are refused regardless.
 */
@Injectable()
export class TokenRevocationService {
  private readonly revokedJti = new Map<string, number>();
  private readonly userCutoff = new Map<string, number>();
  private lastPrune = 0;

  revoke(jti: string | undefined, expSeconds: number | undefined) {
    if (!jti) return;
    const expiresAt = (expSeconds ?? Math.floor(Date.now() / 1000) + 24 * 3600) * 1000;
    this.revokedJti.set(jti, expiresAt);
    this.prune();
  }

  revokeAllForUser(userId: string) {
    // iat has one-second resolution; a token issued in this same second is also cut off.
    this.userCutoff.set(userId, Math.floor(Date.now() / 1000));
  }

  isRevoked(payload: { jti?: string; sub?: string; iat?: number }): boolean {
    this.prune();
    if (payload.jti && this.revokedJti.has(payload.jti)) return true;
    const cutoff = payload.sub ? this.userCutoff.get(payload.sub) : undefined;
    return cutoff !== undefined && (payload.iat ?? 0) <= cutoff;
  }

  private prune() {
    const now = Date.now();
    if (now - this.lastPrune < 60_000) return;
    this.lastPrune = now;
    for (const [jti, expiresAt] of this.revokedJti) {
      if (expiresAt <= now) this.revokedJti.delete(jti);
    }
  }
}
