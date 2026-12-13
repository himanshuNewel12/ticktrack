import { Controller, Get, Post, Patch, Delete, Body, Param, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard, PermissionsGuard } from '../auth/guards/rbac.guard';
import { Permissions } from '../auth/decorators/rbac.decorator';
import { Permission } from '../auth/constants/rbac.constants';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ListsService } from './lists.service';
import { CreateListDto, UpdateListDto } from './dto/list.dto';

@ApiTags('Lists')
@ApiBearerAuth()
@Controller({ path: 'lists', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class ListsController {
  constructor(private readonly listsService: ListsService) {}

  @Get()
  @Permissions(Permission.ACTIVITY_VIEW)
  @ApiOperation({ summary: 'Get the task lists of the user: system lists, own lists and projects the user is involved in' })
  findAll(@CurrentUser() user: any) {
    return this.listsService.findAll({ id: user.userId, role: user.role });
  }

  @Post()
  @Permissions(Permission.ACTIVITY_VIEW)
  @ApiOperation({ summary: 'Create a new user custom task list' })
  create(@Body() dto: CreateListDto, @CurrentUser() user: any) {
    return this.listsService.create(dto, { id: user.userId });
  }

  @Patch(':id')
  @Permissions(Permission.ACTIVITY_VIEW)
  @ApiOperation({ summary: 'Update one of your own task lists' })
  update(@Param('id') id: string, @Body() dto: UpdateListDto, @CurrentUser() user: any) {
    return this.listsService.update(id, dto, { id: user.userId });
  }

  @Delete(':id')
  @Permissions(Permission.ACTIVITY_VIEW)
  @ApiOperation({ summary: 'Remove a list from your view (never deletes projects or their data)' })
  remove(@Param('id') id: string, @CurrentUser() user: any) {
    return this.listsService.remove(id, { id: user.userId });
  }
}
