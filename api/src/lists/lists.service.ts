import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { projectAccessWhere } from '../projects/project-access';
import { CreateListDto, UpdateListDto } from './dto/list.dto';

export type TaskListDto = {
  id: string;
  name: string;
  emoji: string;
  color: string;
  system?: boolean;
  order: number;
  created_at: string;
};

/** Per-user caps on the in-memory list state (finding F-16). */
const MAX_CUSTOM_LISTS_PER_USER = 50;
const MAX_HIDDEN_LISTS_PER_USER = 500;
/** Upper bound on users tracked in memory; the oldest entries are dropped beyond it. */
const MAX_TRACKED_USERS = 10_000;

/**
 * Task lists shown in the mobile app: three system lists, the user's own custom lists and
 * the projects the user is involved in.
 *
 * Removing a list only hides it for that user. This service never deletes projects or
 * project data (finding F-01): that belongs to the web application behind PROJECT_DELETE.
 */
@Injectable()
export class ListsService {
  private customLists: Map<string, TaskListDto[]> = new Map();
  private deletedListIds: Map<string, Set<string>> = new Map();

  constructor(private prisma: PrismaService) {}

  async findAll(user: { id: string; role: string }): Promise<TaskListDto[]> {
    const userDeleted = this.deletedListIds.get(user.id) ?? new Set();

    const systemLists: TaskListDto[] = [
      { id: 'inbox', name: 'Inbox', emoji: '📥', color: '#3B82F6', system: true, order: 0, created_at: new Date().toISOString() },
      { id: 'personal', name: 'Personal', emoji: '👤', color: '#10B981', system: true, order: 1, created_at: new Date().toISOString() },
      { id: 'work', name: 'Work', emoji: '💼', color: '#8B5CF6', system: true, order: 2, created_at: new Date().toISOString() },
    ];

    // Only projects the user manages, created or is allocated to (findings F-01, F-14).
    const projects = await this.prisma.project.findMany({
      where: projectAccessWhere(user),
      select: { id: true, name: true, createdAt: true },
      orderBy: { name: 'asc' },
    });

    const projectLists: TaskListDto[] = projects.map((p, idx) => ({
      id: p.id,
      name: p.name,
      emoji: '📁',
      color: '#F59E0B',
      system: false,
      order: systemLists.length + idx,
      created_at: p.createdAt.toISOString(),
    }));

    const userCustom = this.customLists.get(user.id) ?? [];

    const all = [...systemLists, ...userCustom, ...projectLists];
    return all.filter((item) => !userDeleted.has(item.id));
  }

  async create(dto: CreateListDto, user: { id: string }): Promise<TaskListDto> {
    const current = this.customLists.get(user.id) ?? [];
    if (current.length >= MAX_CUSTOM_LISTS_PER_USER) {
      throw new BadRequestException(`You can have at most ${MAX_CUSTOM_LISTS_PER_USER} lists`);
    }

    const list: TaskListDto = {
      id: `list-${randomUUID()}`,
      name: dto.name.trim(),
      emoji: dto.emoji || '📁',
      color: dto.color || '#3B82F6',
      system: false,
      order: 100,
      created_at: new Date().toISOString(),
    };

    this.remember(this.customLists, user.id, [...current, list]);
    return list;
  }

  async update(id: string, dto: UpdateListDto, user: { id: string }): Promise<TaskListDto> {
    const current = this.customLists.get(user.id) ?? [];
    const index = current.findIndex((item) => item.id === id);
    if (index === -1) throw new NotFoundException('List not found');

    // Only the editable fields; id, system and created_at cannot be overwritten.
    const { name, emoji, color, order } = dto;
    current[index] = {
      ...current[index],
      ...(name !== undefined ? { name: name.trim() } : {}),
      ...(emoji !== undefined ? { emoji } : {}),
      ...(color !== undefined ? { color } : {}),
      ...(order !== undefined ? { order } : {}),
    };
    return current[index];
  }

  async remove(id: string, user: { id: string }): Promise<{ success: boolean }> {
    const current = this.customLists.get(user.id) ?? [];
    const isCustom = current.some((item) => item.id === id);

    if (isCustom) {
      this.customLists.set(user.id, current.filter((item) => item.id !== id));
    } else {
      // A system or project list: hide it for this user only.
      const hidden = this.deletedListIds.get(user.id) ?? new Set<string>();
      if (hidden.size >= MAX_HIDDEN_LISTS_PER_USER) {
        throw new BadRequestException('Too many hidden lists');
      }
      hidden.add(String(id).slice(0, 100));
      this.remember(this.deletedListIds, user.id, hidden);
    }

    return { success: true };
  }

  private remember<V>(map: Map<string, V>, userId: string, value: V) {
    map.delete(userId);
    if (map.size >= MAX_TRACKED_USERS) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(userId, value);
  }
}
