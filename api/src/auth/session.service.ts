import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { sessionMaxAgeMs } from './auth.config';

/** How long a session lookup is reused before the database is asked again. */
const CACHE_TTL_MS = 15_000;
const CACHE_MAX_ENTRIES = 20_000;

/**
 * Database-backed sessions (finding R-03). Every login creates one `RefreshToken` row; its
 * id is the session id (`sid`) carried by every access token of that session, and
 * refresh rotates the token in the same row, so the id stays stable. Logout, "sign out
 * everywhere" and a password reset delete the rows, which ends the matching access tokens
 * on every instance and after a restart. The existing table is used, so no schema change.
 *
 * Lookups are cached briefly: on the instance that handled the logout the session ends
 * at once; other instances notice within CACHE_TTL_MS.
 */
@Injectable()
export class SessionService {
  private readonly cache = new Map<string, { at: number; userId: string; active: boolean }>();

  constructor(private readonly prisma: PrismaService) {}

  async isActive(sessionId: string, userId: string, now = Date.now()): Promise<boolean> {
    const hit = this.cache.get(sessionId);
    if (hit && now - hit.at < CACHE_TTL_MS) return hit.active && hit.userId === userId;

    const row = await this.prisma.refreshToken.findUnique({
      where: { id: sessionId },
      select: { userId: true, expiresAt: true, createdAt: true },
    });
    // A session also ends SESSION_MAX_AGE_DAYS after sign-in (findings T-02, U-01).
    const active = Boolean(
      row &&
        row.userId === userId &&
        row.expiresAt.getTime() > now &&
        (!row.createdAt || row.createdAt.getTime() + sessionMaxAgeMs() > now),
    );

    if (this.cache.size >= CACHE_MAX_ENTRIES) this.cache.clear();
    this.cache.set(sessionId, { at: now, userId, active });
    return active;
  }

  invalidate(sessionId: string | undefined) {
    if (sessionId) this.cache.delete(sessionId);
  }

  invalidateUser(userId: string) {
    for (const [sessionId, entry] of this.cache) {
      if (entry.userId === userId) this.cache.delete(sessionId);
    }
  }
}
