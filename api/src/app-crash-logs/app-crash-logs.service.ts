import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateAppCrashLogDto } from './dto/create-app-crash-log.dto';
import { jsonDepth, redactSensitive } from '../common/redact';

/** Limits on the free-form `extra` object (finding F-10). */
const MAX_EXTRA_BYTES = 4096;
const MAX_EXTRA_DEPTH = 4;

function boundedExtra(extra: unknown): Prisma.InputJsonValue | undefined {
  if (extra === undefined || extra === null) return undefined;
  if (jsonDepth(extra, MAX_EXTRA_DEPTH + 2) > MAX_EXTRA_DEPTH) {
    return { dropped: 'extra nested too deeply' };
  }
  const redacted = redactSensitive(extra);
  const json = JSON.stringify(redacted);
  if (Buffer.byteLength(json, 'utf8') > MAX_EXTRA_BYTES) {
    return { dropped: 'extra too large', bytes: Buffer.byteLength(json, 'utf8') };
  }
  return redacted as Prisma.InputJsonValue;
}

@Injectable()
export class AppCrashLogsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    dto: CreateAppCrashLogDto,
    ipAddress: string | undefined,
    reporter: { id: string; email: string } | null,
  ) {
    // Identity is never taken from the request body: it comes from the token or is empty.
    const { occurredAt, extra, userId: _userId, userEmail: _userEmail, ...rest } = dto;
    const row = await this.prisma.appCrashLog.create({
      data: {
        ...rest,
        userId: reporter?.id ?? null,
        userEmail: reporter?.email ?? null,
        fatal: dto.fatal ?? false,
        extra: boundedExtra(extra),
        ipAddress: ipAddress ?? null,
        occurredAt: occurredAt ? new Date(occurredAt) : new Date(),
      },
      select: { id: true },
    });
    return { id: row.id };
  }

  async list(query: { type?: string; deviceModel?: string; userEmail?: string; page?: number; limit?: number }) {
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 200);
    const page = Math.max(Number(query.page) || 1, 1);
    const where: Prisma.AppCrashLogWhereInput = {
      ...(query.type ? { type: query.type } : {}),
      ...(query.deviceModel ? { deviceModel: { contains: query.deviceModel, mode: 'insensitive' } } : {}),
      ...(query.userEmail ? { userEmail: { contains: query.userEmail, mode: 'insensitive' } } : {}),
    };
    const [data, total] = await Promise.all([
      this.prisma.appCrashLog.findMany({
        where,
        orderBy: { occurredAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.appCrashLog.count({ where }),
    ]);
    return { data, total, page, limit };
  }
}
