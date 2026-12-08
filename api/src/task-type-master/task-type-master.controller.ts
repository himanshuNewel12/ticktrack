import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { TaskTypeMasterService } from './task-type-master.service';

@ApiTags('Task Type Master')
@ApiBearerAuth()
@Controller('task-type-master')
@UseGuards(JwtAuthGuard)
export class TaskTypeMasterController {
  constructor(private readonly service: TaskTypeMasterService) {}

  @Get()
  @ApiOperation({ summary: 'Get the full task type master tree, optionally including inactive entries' })
  getTree(@Query('includeInactive') includeInactive?: string) {
    return this.service.getTree(includeInactive === 'true');
  }
}
