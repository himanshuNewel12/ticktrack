import { BadRequestException } from '@nestjs/common';

/**
 * One daily upload allowance per user, shared by file attachments and voice notes
 * (findings F-13, N-07). FILE_UPLOAD_DAILY_MB, default 500. Kept in memory: it resets on
 * restart and is per instance, so it bounds abuse rather than metering storage.
 */
function dailyQuotaBytes(): number {
  const value = Number(process.env.FILE_UPLOAD_DAILY_MB);
  return Math.floor((Number.isFinite(value) && value > 0 ? value : 500) * 1024 * 1024);
}

const usage = new Map<string, { day: string; bytes: number }>();

export function consumeUploadQuota(userId: string, bytes: number) {
  const day = new Date().toISOString().slice(0, 10);
  const entry = usage.get(userId);
  const used = entry && entry.day === day ? entry.bytes : 0;
  if (used + bytes > dailyQuotaBytes()) {
    throw new BadRequestException('Daily upload limit reached. Please try again tomorrow.');
  }
  if (usage.size > 10_000) usage.clear();
  usage.set(userId, { day, bytes: used + bytes });
}

/** Test helper. */
export function resetUploadQuota() {
  usage.clear();
}
