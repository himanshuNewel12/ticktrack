import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateTaskTypeDto } from './dto/create-task-type.dto';
import { CreateActivityDto } from './dto/create-activity.dto';
import { CreateSubActivityDto } from './dto/create-sub-activity.dto';
import { UpdateTaskTypeDto } from './dto/update-task-type.dto';
import { UpdateActivityDto } from './dto/update-activity.dto';
import { UpdateSubActivityDto } from './dto/update-sub-activity.dto';

@Injectable()
export class TaskTypeMasterService {
  constructor(private readonly prisma: PrismaService) {}

  // ── Task Types ────────────────────────────────────────────────────────────

  async getTree(includeInactive = false) {
    const where = includeInactive ? {} : { isActive: true };
    return this.prisma.taskTypeMaster.findMany({
      where,
      orderBy: { name: 'asc' },
      include: {
        activities: {
          where: includeInactive ? {} : { isActive: true },
          orderBy: { name: 'asc' },
          include: {
            subActivities: {
              where: includeInactive ? {} : { isActive: true },
              orderBy: { name: 'asc' },
            },
          },
        },
      },
    });
  }

  async createTaskType(dto: CreateTaskTypeDto, userId: string) {
    const existing = await this.prisma.taskTypeMaster.findFirst({
      where: { name: { equals: dto.name, mode: 'insensitive' } },
    });
    if (existing) {
      throw new ConflictException(`Task type "${dto.name}" already exists`);
    }
    return this.prisma.taskTypeMaster.create({
      data: { ...dto, createdById: userId, updatedById: userId },
    });
  }

  async updateTaskType(id: string, dto: UpdateTaskTypeDto, userId: string) {
    const record = await this.prisma.taskTypeMaster.findUnique({ where: { id } });
    if (!record) throw new NotFoundException(`Task type not found`);

    if (dto.name && dto.name.toLowerCase() !== record.name.toLowerCase()) {
      const conflict = await this.prisma.taskTypeMaster.findFirst({
        where: { name: { equals: dto.name, mode: 'insensitive' }, id: { not: id } },
      });
      if (conflict) throw new ConflictException(`Task type "${dto.name}" already exists`);
    }

    // Cascade deactivate in a transaction
    if (dto.isActive === false) {
      return this.prisma.$transaction(async (tx) => {
        const activityIds = (
          await tx.taskActivityMaster.findMany({ where: { taskTypeId: id }, select: { id: true } })
        ).map((a) => a.id);

        if (activityIds.length) {
          await tx.taskSubActivityMaster.updateMany({
            where: { activityId: { in: activityIds } },
            data: { isActive: false, updatedById: userId },
          });
          await tx.taskActivityMaster.updateMany({
            where: { taskTypeId: id },
            data: { isActive: false, updatedById: userId },
          });
        }

        return tx.taskTypeMaster.update({
          where: { id },
          data: { ...dto, updatedById: userId },
        });
      });
    }

    return this.prisma.taskTypeMaster.update({
      where: { id },
      data: { ...dto, updatedById: userId },
    });
  }

  // ── Activities ────────────────────────────────────────────────────────────

  async getActivitiesForTaskType(taskTypeId: string, includeInactive = false) {
    const taskType = await this.prisma.taskTypeMaster.findUnique({ where: { id: taskTypeId } });
    if (!taskType) throw new NotFoundException(`Task type not found`);

    return this.prisma.taskActivityMaster.findMany({
      where: { taskTypeId, ...(includeInactive ? {} : { isActive: true }) },
      orderBy: { name: 'asc' },
      include: {
        subActivities: {
          where: includeInactive ? {} : { isActive: true },
          orderBy: { name: 'asc' },
        },
      },
    });
  }

  async createActivity(dto: CreateActivityDto, userId: string) {
    const taskType = await this.prisma.taskTypeMaster.findUnique({ where: { id: dto.taskTypeId } });
    if (!taskType) throw new NotFoundException(`Task type not found`);

    const existing = await this.prisma.taskActivityMaster.findFirst({
      where: { taskTypeId: dto.taskTypeId, name: { equals: dto.name, mode: 'insensitive' } },
    });
    if (existing) {
      throw new ConflictException(
        `Activity "${dto.name}" already exists for task type "${taskType.name}"`,
      );
    }

    return this.prisma.taskActivityMaster.create({
      data: { ...dto, createdById: userId, updatedById: userId },
    });
  }

  async updateActivity(id: string, dto: UpdateActivityDto, userId: string) {
    const record = await this.prisma.taskActivityMaster.findUnique({ where: { id } });
    if (!record) throw new NotFoundException(`Activity not found`);

    if (dto.name && dto.name.toLowerCase() !== record.name.toLowerCase()) {
      const conflict = await this.prisma.taskActivityMaster.findFirst({
        where: {
          taskTypeId: record.taskTypeId,
          name: { equals: dto.name, mode: 'insensitive' },
          id: { not: id },
        },
      });
      if (conflict) {
        throw new ConflictException(`Activity "${dto.name}" already exists for this task type`);
      }
    }

    if (dto.isActive === false) {
      return this.prisma.$transaction(async (tx) => {
        await tx.taskSubActivityMaster.updateMany({
          where: { activityId: id },
          data: { isActive: false, updatedById: userId },
        });
        return tx.taskActivityMaster.update({
          where: { id },
          data: { ...dto, updatedById: userId },
        });
      });
    }

    return this.prisma.taskActivityMaster.update({
      where: { id },
      data: { ...dto, updatedById: userId },
    });
  }

  // ── Sub-Activities ────────────────────────────────────────────────────────

  async getSubActivitiesForActivity(activityId: string, includeInactive = false) {
    const activity = await this.prisma.taskActivityMaster.findUnique({ where: { id: activityId } });
    if (!activity) throw new NotFoundException(`Activity not found`);

    return this.prisma.taskSubActivityMaster.findMany({
      where: { activityId, ...(includeInactive ? {} : { isActive: true }) },
      orderBy: { name: 'asc' },
    });
  }

  async createSubActivity(dto: CreateSubActivityDto, userId: string) {
    const activity = await this.prisma.taskActivityMaster.findUnique({
      where: { id: dto.activityId },
    });
    if (!activity) throw new NotFoundException(`Activity not found`);

    const existing = await this.prisma.taskSubActivityMaster.findFirst({
      where: { activityId: dto.activityId, name: { equals: dto.name, mode: 'insensitive' } },
    });
    if (existing) {
      throw new ConflictException(
        `Sub-activity "${dto.name}" already exists for activity "${activity.name}"`,
      );
    }

    return this.prisma.taskSubActivityMaster.create({
      data: { ...dto, createdById: userId, updatedById: userId },
    });
  }

  async updateSubActivity(id: string, dto: UpdateSubActivityDto, userId: string) {
    const record = await this.prisma.taskSubActivityMaster.findUnique({ where: { id } });
    if (!record) throw new NotFoundException(`Sub-activity not found`);

    if (dto.name && dto.name.toLowerCase() !== record.name.toLowerCase()) {
      const conflict = await this.prisma.taskSubActivityMaster.findFirst({
        where: {
          activityId: record.activityId,
          name: { equals: dto.name, mode: 'insensitive' },
          id: { not: id },
        },
      });
      if (conflict) {
        throw new ConflictException(`Sub-activity "${dto.name}" already exists for this activity`);
      }
    }

    return this.prisma.taskSubActivityMaster.update({
      where: { id },
      data: { ...dto, updatedById: userId },
    });
  }

  // Excel bulk upload was removed from this service (finding S-02): no route used it.
}
