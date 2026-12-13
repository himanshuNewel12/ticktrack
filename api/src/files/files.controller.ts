import {
  BadRequestException, Controller, Delete, ForbiddenException, Get, NotFoundException, Post, Query, UploadedFile,
  UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard, PermissionsGuard } from '../auth/guards/rbac.guard';
import { Permissions } from '../auth/decorators/rbac.decorator';
import { Permission } from '../auth/constants/rbac.constants';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { S3Service, USER_FILES_PREFIX } from './s3.service';

@ApiTags('Files')
@ApiBearerAuth()
@Controller({ path: 'files', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class FilesController {
  constructor(
    private readonly s3: S3Service,
    private readonly prisma: PrismaService,
  ) {}

  @Post('upload')
  @Permissions(Permission.ACTIVITY_VIEW)
  @ApiOperation({ summary: 'Upload a file to S3; returns its key to store on the owning record' })
  @ApiConsumes('multipart/form-data')
  // Size / part limits come from MulterModule in FilesModule (uploadLimits()).
  @UseInterceptors(FileInterceptor('file'))
  upload(@UploadedFile() file: Express.Multer.File, @CurrentUser() actor: any) {
    return this.s3.upload(file, `users/${actor.userId}`, actor.userId);
  }

  @Get('url')
  @Permissions(Permission.ACTIVITY_VIEW)
  @ApiOperation({ summary: 'Temporary download URL for a file you uploaded or that is attached to an activity you can see' })
  async url(@Query('key') key: string, @CurrentUser() actor: any) {
    this.assertKey(key);
    await this.assertCanDownload(key, actor);
    return { url: await this.s3.getDownloadUrl(key) };
  }

  @Delete()
  @Permissions(Permission.ACTIVITY_VIEW)
  @ApiOperation({ summary: 'Delete one of your uploaded files' })
  async remove(@Query('key') key: string, @CurrentUser() actor: any) {
    this.assertKey(key);
    if (!key.startsWith(`users/${actor.userId}/`) && actor.role !== 'ADMIN') {
      throw new ForbiddenException('You can only delete your own files');
    }
    await this.s3.delete(key);
    return { deleted: true };
  }

  private assertKey(key?: string) {
    if (
      !key ||
      typeof key !== 'string' ||
      key.length > 512 ||
      key.includes('..') ||
      !key.startsWith(USER_FILES_PREFIX)
    ) {
      throw new BadRequestException('Invalid file key');
    }
  }

  /**
   * Finding F-05: a signed URL is issued only for the caller's own uploads, or for a file
   * attached to a remark on an activity the caller can see (creator, assigner, assignee,
   * watcher or escalator). Anything else answers 404, so keys cannot be probed.
   */
  private async assertCanDownload(key: string, actor: { userId: string; role: string }) {
    if (actor.role === 'ADMIN' || key.startsWith(`users/${actor.userId}/`)) return;

    const userId = actor.userId;
    const attachedTo = await this.prisma.activityAction.findFirst({
      where: {
        attachments: { array_contains: [{ key }] },
        activity: {
          OR: [
            { createdById: userId },
            { assignedById: userId },
            { assignees: { some: { userId } } },
            { watchers: { some: { userId } } },
            { escalators: { some: { userId } } },
          ],
        },
      },
      select: { id: true },
    });
    if (!attachedTo) throw new NotFoundException('File not found');
  }
}
