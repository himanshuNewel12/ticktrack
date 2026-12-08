import { Module } from '@nestjs/common';
import { TaskTypeMasterController } from './task-type-master.controller';
import { TaskTypeMasterService } from './task-type-master.service';

@Module({
  controllers: [TaskTypeMasterController],
  providers: [TaskTypeMasterService],
})
export class TaskTypeMasterModule {}
