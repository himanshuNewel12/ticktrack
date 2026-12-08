import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { CommonModule } from '../common/common.module';
import { NumberSeriesService } from '../admin-config/number-series.service';

@Module({
  imports: [CommonModule],
  controllers: [UsersController],
  providers: [UsersService, NumberSeriesService],
})
export class UsersModule {}
