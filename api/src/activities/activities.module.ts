import { Module } from '@nestjs/common';
import { ActivitiesService } from './activities.service';
import { ActivitiesController } from './activities.controller';
import { ActivityVoiceService } from './activity-voice.service';
import { NotificationsModule } from '../notifications/notifications.module';

// ActivityRecurrenceCron is intentionally NOT registered here: the main backend owns all
// scheduled jobs. Registering it in both services would generate occurrences twice.
@Module({
  imports: [NotificationsModule],
  controllers: [ActivitiesController],
  providers: [ActivitiesService, ActivityVoiceService],
})
export class ActivitiesModule {}
