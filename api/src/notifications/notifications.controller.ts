import { Controller, Get, Patch, Put, Param, Body, UseGuards, Query } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { NotificationsService } from './notifications.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { UpdatePushTokenDto } from './dto/update-push-token.dto';

/** Upper bound for ?limit= on GET /user-alerts (finding F-16). */
const MAX_ALERTS = 100;

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('user-alerts')
@UseGuards(JwtAuthGuard)
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'Get a list of the current user notifications with an optional limit and scope' })
  async getNotifications(
    @CurrentUser('id') userId: string,
    @Query('limit') limit?: string,
    @Query('scope') scope?: string,
  ) {
    const parsed = Number.parseInt(limit ?? '', 10);
    const safeLimit = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), MAX_ALERTS) : 20;
    return this.notificationsService.getAll(userId, safeLimit, scope);
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark a single notification as read by ID' })
  async markRead(@Param('id') id: string, @CurrentUser('id') userId: string) {
    return this.notificationsService.markRead(id, userId);
  }

  @Patch('mark-all-read')
  @ApiOperation({ summary: 'Mark all of the current user notifications as read' })
  async markAllRead(@CurrentUser('id') userId: string) {
    return this.notificationsService.markAllRead(userId);
  }

  @Put('push-token')
  @ApiOperation({ summary: 'Register Expo push notification token for mobile device' })
  async updatePushToken(
    @CurrentUser('id') userId: string,
    @Body() body: UpdatePushTokenDto,
  ) {
    return this.notificationsService.updatePushToken(userId, body.pushToken ?? null);
  }
}
