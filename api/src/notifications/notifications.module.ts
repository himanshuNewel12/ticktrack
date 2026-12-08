import { Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { EmailService } from './email.service';
import { EmailLogService } from './email-log.service';

// Reminder schedulers / crons stay in the main backend only.
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, EmailService, EmailLogService],
  exports: [NotificationsService, EmailService, EmailLogService],
})
export class NotificationsModule {}
