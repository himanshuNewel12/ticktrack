import {
  BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { consumeUploadQuota } from '../common/upload-quota';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** Folder (inside UPLOAD_DIR) that holds activity voice notes. */
const VOICE_DIR = 'activity-voice';
export const MAX_VOICE_BYTES = 5 * 1024 * 1024;

/** Stored file names are always `<uuid>.<ext>` — this is also what the API accepts back. */
export const VOICE_FILE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(m4a|mp4|aac|mp3|wav|3gp|webm|ogg|caf)$/i;

const MIME_BY_EXT: Record<string, string> = {
  m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', mp3: 'audio/mpeg',
  wav: 'audio/wav', '3gp': 'audio/3gpp', webm: 'audio/webm', ogg: 'audio/ogg', caf: 'audio/x-caf',
};

/** Multer limits for the voice upload route (finding F-13). */
export const VOICE_UPLOAD_LIMITS = { fileSize: MAX_VOICE_BYTES, files: 1, fields: 5, parts: 6, fieldSize: 16 * 1024 };

/** First-bytes check per audio container, so a renamed HTML or script file is refused. */
function looksLikeAudio(ext: string, head: Buffer): boolean {
  const at = (text: string, offset = 0) =>
    head.length >= offset + text.length && head.toString('latin1', offset, offset + text.length) === text;
  switch (ext) {
    case 'm4a':
    case 'mp4':
    case '3gp':
      return at('ftyp', 4);
    case 'mp3':
      return at('ID3') || (head.length > 1 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
    case 'aac':
      return at('ID3') || (head.length > 1 && head[0] === 0xff && (head[1] & 0xf6) === 0xf0);
    case 'wav':
      return at('RIFF') && at('WAVE', 8);
    case 'ogg':
      return at('OggS');
    case 'webm':
      return head.length > 3 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    case 'caf':
      return at('caff');
    default:
      return false;
  }
}

/** Voice notes not linked to any activity after this many hours are deleted (N-07). */
function orphanMaxAgeMs(): number {
  const hours = Number(process.env.VOICE_ORPHAN_HOURS);
  return (Number.isFinite(hours) && hours > 0 ? hours : 48) * 3600 * 1000;
}
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
/** How long the uploader may play back a note that is not linked to an activity yet. */
const UPLOADER_ACCESS_MS = 24 * 3600 * 1000;

@Injectable()
export class ActivityVoiceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ActivityVoiceService.name);
  private readonly dir: string;
  private readonly uploadedBy = new Map<string, { userId: string; at: number }>();
  private cleanupTimer?: NodeJS.Timeout;

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    this.dir = path.resolve(config.get<string>('UPLOAD_DIR') || './uploads', VOICE_DIR);
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /**
   * Hourly removal of voice notes that were never attached to an activity (finding N-07).
   * Only local files are touched; the database is read, never written, so running it in
   * more than one instance is harmless. Disable with VOICE_CLEANUP_ENABLED=false.
   */
  onModuleInit() {
    if ((process.env.VOICE_CLEANUP_ENABLED ?? 'true').toLowerCase() === 'false') return;
    this.cleanupTimer = setInterval(() => void this.removeOrphans().catch(() => undefined), CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }

  onModuleDestroy() {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  async save(file: Express.Multer.File | undefined, userId: string) {
    if (!file?.buffer?.length) throw new BadRequestException('No audio file received');
    const ext = (file.originalname.split('.').pop() || '').toLowerCase();
    if (!MIME_BY_EXT[ext] || (!file.mimetype.startsWith('audio/') && file.mimetype !== 'video/mp4')) {
      throw new BadRequestException('Unsupported audio format');
    }
    if (!looksLikeAudio(ext, file.buffer.subarray(0, 64))) {
      throw new BadRequestException('Unsupported audio format');
    }
    // Voice notes count towards the same daily allowance as file uploads (finding N-07).
    consumeUploadQuota(userId, file.size);

    const fileName = `${randomUUID()}.${ext}`;
    await fs.promises.writeFile(path.join(this.dir, fileName), file.buffer);
    this.rememberUploader(fileName, userId);
    return { file: fileName };
  }

  /** Rejects a file name that the client sent back but that was never uploaded. */
  assertExists(fileName: string) {
    if (!VOICE_FILE_PATTERN.test(fileName) || !fs.existsSync(path.join(this.dir, fileName))) {
      throw new BadRequestException('Voice note not found — record it again');
    }
  }

  /**
   * Playback access (finding N-07): admins, the uploader for a day after uploading, or
   * anyone who can see an activity that uses the note (creator, assigner, assignee,
   * watcher, escalator). Anything else answers 404, so file names cannot be probed.
   */
  async assertCanStream(fileName: string, actor: { userId: string; role: string }) {
    if (!VOICE_FILE_PATTERN.test(fileName)) throw new NotFoundException('Voice note not found');
    if (actor.role === 'ADMIN') return;

    const upload = this.uploadedBy.get(fileName);
    if (upload && upload.userId === actor.userId && Date.now() - upload.at < UPLOADER_ACCESS_MS) return;

    const userId = actor.userId;
    const visibleActivity = {
      OR: [
        { createdById: userId },
        { assignedById: userId },
        { assignees: { some: { userId } } },
        { watchers: { some: { userId } } },
        { escalators: { some: { userId } } },
      ],
    };
    const linked = await this.prisma.activity.findFirst({
      where: {
        AND: [
          visibleActivity,
          { OR: [{ descriptionAudioFile: fileName }, { actions: { some: { audioFile: fileName } } }] },
        ],
      },
      select: { id: true },
    });
    if (!linked) throw new NotFoundException('Voice note not found');
  }

  /** Deletes voice files older than VOICE_ORPHAN_HOURS that no activity refers to. */
  async removeOrphans(now = Date.now()): Promise<number> {
    const cutoff = now - orphanMaxAgeMs();
    const candidates: string[] = [];
    for (const name of await fs.promises.readdir(this.dir)) {
      if (!VOICE_FILE_PATTERN.test(name)) continue;
      const stat = await fs.promises.stat(path.join(this.dir, name)).catch(() => null);
      if (stat?.isFile() && stat.mtimeMs < cutoff) candidates.push(name);
    }

    let removed = 0;
    for (let i = 0; i < candidates.length; i += 500) {
      const batch = candidates.slice(i, i + 500);
      const [described, remarked] = await Promise.all([
        this.prisma.activity.findMany({ where: { descriptionAudioFile: { in: batch } }, select: { descriptionAudioFile: true } }),
        this.prisma.activityAction.findMany({ where: { audioFile: { in: batch } }, select: { audioFile: true } }),
      ]);
      const used = new Set<string>([
        ...described.map((a) => a.descriptionAudioFile!),
        ...remarked.map((a) => a.audioFile!),
      ]);
      for (const name of batch) {
        if (used.has(name)) continue;
        await fs.promises.unlink(path.join(this.dir, name)).then(() => removed++, () => undefined);
        this.uploadedBy.delete(name);
      }
    }
    if (removed) this.logger.log(`Removed ${removed} orphaned voice note(s)`);
    return removed;
  }

  private rememberUploader(fileName: string, userId: string) {
    const now = Date.now();
    if (this.uploadedBy.size >= 20_000) {
      for (const [name, entry] of this.uploadedBy) {
        if (now - entry.at >= UPLOADER_ACCESS_MS) this.uploadedBy.delete(name);
      }
      if (this.uploadedBy.size >= 20_000) this.uploadedBy.clear();
    }
    this.uploadedBy.set(fileName, { userId, at: now });
  }

  resolve(fileName: string) {
    if (!VOICE_FILE_PATTERN.test(fileName)) throw new NotFoundException('Voice note not found');
    const fullPath = path.join(this.dir, fileName);
    if (!fs.existsSync(fullPath)) throw new NotFoundException('Voice note not found');
    return { fullPath, mime: MIME_BY_EXT[fileName.split('.').pop()!.toLowerCase()] };
  }
}
