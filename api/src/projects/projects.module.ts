import { Module } from '@nestjs/common';
import { ProjectsService } from './projects.service';
import { ProjectsController } from './projects.controller';
import { NotificationsModule } from '../notifications/notifications.module';
import { NumberSeriesService } from '../admin-config/number-series.service';

@Module({
  imports: [NotificationsModule],
  controllers: [ProjectsController],
  providers: [ProjectsService, NumberSeriesService],
  exports: [ProjectsService],
})
export class ProjectsModule {}
