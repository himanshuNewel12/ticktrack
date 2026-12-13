import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface ActiveUserRecord {
  id: string;
  email: string;
  isActive: boolean;
  failedAttempts: number;
  updatedAt: Date;
  role: string;
  permissions: string[];
}

/** How long a user lookup is reused before the database is asked again. */
const CACHE_TTL_MS = 30_000;
const CACHE_MAX_ENTRIES = 5_000;

/**
 * Loads the caller's current status, role and permissions for every authenticated request
 * (finding F-08), with a short cache so a burst of requests costs one query. Role and
 * permission changes, deactivation and lock-out therefore take effect within CACHE_TTL_MS
 * instead of when the token expires.
 */
@Injectable()
export class ActiveUserService {
  private readonly cache = new Map<string, { at: number; record: ActiveUserRecord | null }>();

  constructor(private readonly prisma: PrismaService) {}

  async get(userId: string): Promise<ActiveUserRecord | null> {
    const hit = this.cache.get(userId);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.record;

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        isActive: true,
        failedAttempts: true,
        updatedAt: true,
        role: {
          select: {
            name: true,
            permissions: { select: { permission: { select: { name: true } } } },
          },
        },
      },
    });

    const record: ActiveUserRecord | null = user
      ? {
          id: user.id,
          email: user.email,
          isActive: user.isActive,
          failedAttempts: user.failedAttempts,
          updatedAt: user.updatedAt,
          role: user.role?.name ?? '',
          permissions: (user.role?.permissions ?? []).map((rp) => rp.permission.name),
        }
      : null;

    if (this.cache.size >= CACHE_MAX_ENTRIES) this.cache.clear();
    this.cache.set(userId, { at: Date.now(), record });
    return record;
  }

  invalidate(userId: string) {
    this.cache.delete(userId);
  }
}
