import { Controller, Get, Post, Body, Param, Delete, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard, PermissionsGuard } from '../auth/guards/rbac.guard';
import { Permissions } from '../auth/decorators/rbac.decorator';
import { Permission } from '../auth/constants/rbac.constants';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { TimesheetsService } from './timesheets.service';
import { CreateWeeklyTimesheetDto, CreateTimesheetEntryDto } from './dto/create-weekly-timesheet.dto';

@ApiTags('Timesheets')
@ApiBearerAuth()
@Controller({ path: 'timesheets', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class TimesheetsController {
  constructor(private readonly timesheetsService: TimesheetsService) {}

  @Post('weekly')
  @Permissions(Permission.WORKFORCE_TIMESHEET_CREATE)
  getOrCreateWeekly(@Body() dto: CreateWeeklyTimesheetDto, @CurrentUser() actor: any) {
    // Always the caller's own timesheet (finding F-03).
    return this.timesheetsService.getOrCreateWeekly(dto, actor.userId);
  }

  @Get(':id')
  @Permissions(Permission.WORKFORCE_TIMESHEET_VIEW)
  findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: any) {
    return this.timesheetsService.findOne(id, { id: actor.userId, role: actor.role });
  }

  @Post(':id/entry')
  @Permissions(Permission.WORKFORCE_TIMESHEET_CREATE)
  addEntry(@Param('id', ParseUUIDPipe) id: string, @Body() entryDto: CreateTimesheetEntryDto, @CurrentUser() actor: any) {
    return this.timesheetsService.addEntry(id, entryDto, actor.role, actor.userId);
  }

  @Delete('entry/:entryId')
  @Permissions(Permission.WORKFORCE_TIMESHEET_CREATE)
  removeEntry(@Param('entryId', ParseUUIDPipe) entryId: string, @CurrentUser() actor: any) {
    return this.timesheetsService.removeEntry(entryId, { id: actor.userId, role: actor.role });
  }
}
