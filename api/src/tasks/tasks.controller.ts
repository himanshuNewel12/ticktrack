import { Controller, Get, Body, Patch, Param, Delete, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { TasksService } from './tasks.service';
import { UpdateTaskDto } from './dto/update-task.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard, PermissionsGuard } from '../auth/guards/rbac.guard';
import { Permissions } from '../auth/decorators/rbac.decorator';
import { Permission } from '../auth/constants/rbac.constants';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

@ApiTags('Tasks')
@ApiBearerAuth()
@Controller('tasks')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class TasksController {
  constructor(private readonly tasksService: TasksService) {}

  @Get()
  @Permissions(Permission.WORK_TASK_VIEW)
  @ApiOperation({ summary: 'Get a list of tasks with optional filters' })
  findAll(
    @CurrentUser() user: any,
    @Query('projectId') projectId?: string,
    @Query('milestoneId') milestoneId?: string,
    @Query('assigneeId') assigneeId?: string,
    @Query('status') status?: string,
    @Query('crId') crId?: string,
    @Query('parentId') parentId?: string,
  ) {
    return this.tasksService.findAll({ id: user.userId, role: user.role }, projectId, milestoneId, assigneeId, status, crId, parentId);
  }

  @Patch(':id')
  @Permissions(Permission.WORK_TASK_UPDATE)
  @ApiOperation({ summary: 'Update an existing task by ID' })
  update(@Param('id') id: string, @Body() updateTaskDto: UpdateTaskDto, @CurrentUser() user: any) {
    return this.tasksService.update(id, updateTaskDto, { id: user.userId, role: user.role });
  }

  // No separate delete permission exists in the shared role table; the service limits
  // deletion to admins, the project PM and the task creator.
  @Delete(':id')
  @Permissions(Permission.WORK_TASK_UPDATE)
  @ApiOperation({ summary: 'Delete a task by ID' })
  remove(@Param('id') id: string, @CurrentUser() user: any) {
    return this.tasksService.remove(id, { id: user.userId, role: user.role });
  }
}
