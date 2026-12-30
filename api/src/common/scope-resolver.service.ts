import { Injectable } from '@nestjs/common';
import { DataScope } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class ScopeResolverService {
  constructor(private prisma: PrismaService) {}

  async resolveAllowedUserIds(actorId: string, dataScope: DataScope): Promise<string[] | null> {
    switch (dataScope) {
      case DataScope.OWN:
        return [actorId];

      case DataScope.TEAM: {
        const subordinates = await this.prisma.user.findMany({
          where: { reportingAuthorityId: actorId },
          select: { id: true },
        });
        return [actorId, ...subordinates.map(u => u.id)];
      }

      case DataScope.DEPARTMENT: {
        const actor = await this.prisma.user.findUnique({
          where: { id: actorId },
          select: { departmentId: true },
        });
        // No department means no department colleagues. Without this guard the filter
        // `departmentId: undefined` is dropped and every user is returned (finding N-05).
        if (!actor?.departmentId) return [actorId];
        const deptUsers = await this.prisma.user.findMany({
          where: { departmentId: actor.departmentId },
          select: { id: true },
        });
        return [...new Set([actorId, ...deptUsers.map(u => u.id)])];
      }

      case DataScope.PROJECT: {
        const actorAllocations = await this.prisma.allocation.findMany({
          where: { userId: actorId },
          select: { projectId: true },
        });
        const projectIds = actorAllocations.map(a => a.projectId);
        const projectUsers = await this.prisma.allocation.findMany({
          where: { projectId: { in: projectIds } },
          select: { userId: true },
        });
        const ids = projectUsers.map(u => u.userId).filter((id): id is string => id !== null);
        return [...new Set(ids)];
      }

      case DataScope.ALL:
        return null;
    }
  }

  async getDataScope(actorRole: string, permissionName: string): Promise<DataScope> {
    // ADMIN role has full organizational visibility across all features.
    if (actorRole === 'ADMIN') {
      return DataScope.ALL;
    }

    const rolePermission = await this.prisma.rolePermission.findFirst({
      where: {
        role: { name: actorRole },
        permission: { name: permissionName },
      },
    });

    if (rolePermission?.dataScope) {
      return rolePermission.dataScope;
    }

    // Default HR to ALL for workforce visibility if not explicitly set
    if (actorRole === 'HR' && ['USER_READ', 'WORKFORCE_LEAVE_VIEW'].includes(permissionName)) {
      return DataScope.ALL;
    }

    return DataScope.OWN;
  }
}
