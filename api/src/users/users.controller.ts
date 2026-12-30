import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard, PermissionsGuard } from '../auth/guards/rbac.guard';
import { UsersService } from './users.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Permissions } from '../auth/decorators/rbac.decorator';
import { Permission } from '../auth/constants/rbac.constants';

@ApiTags('Users')
@ApiBearerAuth()
@Controller({ path: 'users', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class UsersController {
  constructor(private usersService: UsersService) {}

  // Active users assignable to tasks and activities (workforce roles: PM/TL/USER/HR).
  // Requires ACTIVITY_VIEW (findings F-06, F-14); every app role holds it, so assignee
  // pickers keep working while tokens without permissions are refused.
  @Get('assignable')
  @Permissions(Permission.ACTIVITY_VIEW)
  findAssignable(@CurrentUser() actor: any) {
    return this.usersService.findAssignableUsers(actor.role);
  }
}
