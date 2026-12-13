import { Body, Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AppCrashLogsService } from './app-crash-logs.service';
import { CreateAppCrashLogDto } from './dto/create-app-crash-log.dto';
import { JwtAuthGuard, OptionalJwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Public } from '../auth/decorators/public.decorator';
import { RolesGuard } from '../auth/guards/rbac.guard';
import { Roles } from '../auth/decorators/rbac.decorator';
import { Role } from '../auth/constants/rbac.constants';

@ApiTags('AppCrashLogs')
@Controller('app-crash-logs')
export class AppCrashLogsController {
  constructor(private readonly service: AppCrashLogsService) {}

  // The app can crash before login, so a token is optional (finding F-10). When a valid
  // token is sent the reporter's identity comes from it; without one the report is stored
  // as anonymous and any self-reported user id / e-mail is discarded. Throttled, and
  // size-limited by the DTO and the service.
  @Public()
  @Post()
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60 * 1000 } })
  @ApiOperation({ summary: 'Report a crash or error from the mobile app' })
  create(@Body() dto: CreateAppCrashLogDto, @Req() req: Request) {
    const user = (req as any).user as { userId: string; email: string } | null | undefined;
    return this.service.create(dto, req.ip, user ? { id: user.userId, email: user.email } : null);
  }

  @Get()
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'List app crash logs (admin)' })
  list(
    @Query('type') type?: string,
    @Query('deviceModel') deviceModel?: string,
    @Query('userEmail') userEmail?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.list({ type, deviceModel, userEmail, page: Number(page), limit: Number(limit) });
  }
}
