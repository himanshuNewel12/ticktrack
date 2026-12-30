import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { contentTypeForKey, detectAllowedType } from './file-types';
import { consumeUploadQuota } from '../common/upload-quota';

function envMegabytes(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Multer limits for the upload route (finding F-13): one file of at most MAX_FILE_SIZE_MB
 * (default 25) and a handful of fields. Read when the module starts, after .env is loaded.
 */
export function uploadLimits() {
  return {
    fileSize: Math.floor(envMegabytes('MAX_FILE_SIZE_MB', 25) * 1024 * 1024),
    files: 1,
    fields: 10,
    parts: 12,
    fieldSize: 64 * 1024,
  };
}

/** Every object this service writes or serves lives under this prefix. */
export const USER_FILES_PREFIX = 'users/';


@Injectable()
export class S3Service {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: ConfigService) {
    this.bucket = config.get<string>('AWS_S3_BUCKET') || '';
    this.client = new S3Client({
      region: config.get<string>('AWS_REGION') || 'ap-south-1',
      credentials: {
        accessKeyId: config.get<string>('AWS_ACCESS_KEY_ID') || '',
        secretAccessKey: config.get<string>('AWS_SECRET_ACCESS_KEY') || '',
      },
    });
  }

  /** Uploads under `<folder>/<uuid>-<name>` and returns the object key. */
  async upload(file: Express.Multer.File, folder: string, userId: string) {
    if (!file?.buffer?.length) throw new BadRequestException('No file uploaded');
    if (!this.bucket) throw new BadRequestException('File storage is not configured');

    // Allow-list by extension plus a file-signature check; the client's declared type is
    // ignored (finding F-13).
    const contentType = detectAllowedType(file.originalname, file.buffer);
    if (!contentType) throw new BadRequestException('This file type is not allowed');

    consumeUploadQuota(userId, file.size);

    const safeName = file.originalname.replace(/[^\w.\- ]+/g, '_').slice(-120);
    const key = `${folder}/${randomUUID()}-${safeName}`;
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: file.buffer,
        ContentType: contentType,
        ContentDisposition: 'attachment',
        ServerSideEncryption: 'AES256',
      }),
    );
    return { key, name: file.originalname, size: file.size, mimeType: contentType };
  }

  /**
   * Short-lived download link; the bucket itself stays private. The response is forced to
   * download with a safe content type, so stored HTML/SVG cannot render in the browser.
   */
  async getDownloadUrl(key: string, expiresInSec = 300) {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch {
      throw new NotFoundException('File not found');
    }
    const fileName = (key.split('/').pop() ?? 'file').replace(/^[0-9a-f-]{36}-/i, '').replace(/["\\\r\n]/g, '_');
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: `attachment; filename="${fileName}"`,
        ResponseContentType: contentTypeForKey(key),
      }),
      { expiresIn: expiresInSec },
    );
  }

  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}
