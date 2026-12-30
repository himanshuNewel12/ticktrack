import { Injectable, Logger, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { CRStatus, NotificationType } from '@prisma/client';
import { CreateTaskDto } from './dto/create-task.dto';
import { UpdateTaskDto } from './dto/update-task.dto';
import { PrismaService } from '../prisma/prisma.service';
import { projectAccessWhere } from '../projects/project-access';
import { NotificationsService } from '../notifications/notifications.service';
import { EmailService } from '../notifications/email.service';
import { deriveDailyEffort } from './daily-effort.util';
import {
  checkSubtaskEffortCeiling,
  formatHours,
  resolveEffortHours,
  sumEffortHours,
} from './subtask-rules.util';

const WBS_LEVELS = ['PHASE', 'MODULE', 'TASK', 'SUBTASK'];
const WBS_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const WBS_STATUSES = ['BACKLOG', 'WIP', 'QA', 'COMPLETED'];

// Order defines the columns in the downloadable template and the expected
// import headers. `key` is the normalised header used for case-insensitive matching.
const WBS_COLUMNS: { header: string; key: string; required?: boolean; note: string }[] = [
  { header: 'Title', key: 'title', required: true, note: 'Required. Must be unique within the file (used to link Parent Title).' },
  { header: 'Description', key: 'description', note: 'Optional free text.' },
  { header: 'WBS Level', key: 'wbslevel', note: 'One of: PHASE, MODULE, TASK, SUBTASK.' },
  { header: 'Parent Title', key: 'parenttitle', note: 'REQUIRED for SUBTASK rows and must point to a TASK. Optional for other levels; a row only nests when this is filled.' },
  { header: 'Assignee Email', key: 'assigneeemail', required: true, note: 'Required. Email of the assignee. Blank, an email not found in the system, or a user not allocated to this project, causes the whole row to be skipped.' },
  { header: 'Skills', key: 'skills', note: 'Comma-separated skill names. Unknown names are ignored.' },
  { header: 'Priority', key: 'priority', note: 'One of: LOW, MEDIUM, HIGH, CRITICAL. Defaults to MEDIUM.' },
  { header: 'Status', key: 'status', note: 'One of: BACKLOG, WIP, QA, COMPLETED. Defaults to BACKLOG.' },
  { header: 'Task Type', key: 'tasktype', note: 'Task type name from the system master (e.g. Development, Support). Controls available activities in timesheets. Leave blank to leave unassigned.' },
  { header: 'Plan Start', key: 'planstart', note: 'Planned start date (e.g. 2026-01-31).' },
  { header: 'Plan End', key: 'planend', note: 'Planned end date. Must be on/after Plan Start.' },
  { header: 'Plan Hours', key: 'planhours', note: 'Planned effort in hours (number >= 0).' },
  { header: 'Complexity', key: 'complexity', note: 'Integer from 1 to 5.' },
  { header: 'Progress%', key: 'progress', note: 'Completion percentage from 0 to 100.' },
];

// ── Task Board bulk upload ────────────────────────────────────────────────
// Mirrors the "Create Task" modal on the global Task Board. Unlike the WBS
// importer (which is scoped to one project), Project is a column here so a
// single file can span projects.
const TASK_PRIORITIES = ['Low', 'Medium', 'High', 'Critical'];
const TASK_STATUSES = ['Backlog', 'In Progress', 'In Review', 'Done'];

// Accepts the human labels shown on the board as well as the raw enum values.
const norm = (s: unknown) => (s ?? '').toString().toLowerCase().replace(/[^a-z0-9]/g, '');
const TASK_PRIORITY_MAP: Record<string, string> = {
  low: 'LOW', medium: 'MEDIUM', high: 'HIGH', critical: 'CRITICAL',
};
const TASK_STATUS_MAP: Record<string, string> = {
  backlog: 'BACKLOG',
  inprogress: 'WIP', wip: 'WIP',
  inreview: 'QA', qa: 'QA',
  done: 'COMPLETED', completed: 'COMPLETED',
};

// Order defines both the template columns and the accepted import headers.
const TASK_COLUMNS: { header: string; key: string; required?: boolean; note: string }[] = [
  { header: 'Title', key: 'title', required: true, note: 'Required. The task title.' },
  { header: 'Description', key: 'description', note: 'Optional free text.' },
  { header: 'Start Date', key: 'startdate', required: true, note: 'Required. Format YYYY-MM-DD (e.g. 2026-07-15).' },
  { header: 'End Date', key: 'enddate', required: true, note: 'Required. Must be on/after Start Date.' },
  { header: 'Planned Start Date', key: 'plannedstart', note: 'Optional. Planned start (YYYY-MM-DD).' },
  { header: 'Planned End Date', key: 'plannedend', note: 'Optional. Planned end. Must be on/after Planned Start.' },
  { header: 'Project', key: 'project', required: true, note: 'Required. Pick from the dropdown. If two projects share a name, the dropdown shows a code/id in brackets, e.g. "Process Dashboard [PRJ-001]" — keep the brackets so the correct project is matched.' },
  { header: 'Priority', key: 'priority', note: 'One of: Low, Medium, High, Critical. Defaults to Medium.' },
  { header: 'Status', key: 'status', note: 'One of: Backlog, In Progress, In Review, Done. Defaults to Backlog.' },
  { header: 'Task Type', key: 'tasktype', note: 'Optional. Pick an active task type from the dropdown.' },
  { header: 'Assignees', key: 'assignees', note: 'Optional. Pick a Project first, then choose assignees from the dropdown — it lists only that project\'s allocated users as "Name <email>". For multiple people, type a comma-separated list of these entries (or plain emails). Users not allocated to the project, or unknown, are skipped with a warning (the task is still created).' },
  { header: 'Estimated Effort (Hours)', key: 'effort', note: 'Optional. A number greater than 0.' },
];

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    private prisma: PrismaService,
    private notificationsService: NotificationsService,
    private emailService: EmailService,
  ) {}

  /**
   * Notify people a task has been assigned to them — in-app plus email, subject
   * to each user's notification preferences (checked inside NotificationsService).
   *
   * `taskIds` holding more than one entry is the bulk-import case: those collapse
   * into a single digest per person, because a 200-row import would otherwise
   * send 200 separate mails to the same inbox.
   *
   * Never throws. A mail server outage must not roll back the task the user just
   * created, but it must still be visible in the logs.
   */
  private async notifyAssignees(
    taskIds: string[],
    userIds: string[],
    actorId: string,
  ): Promise<void> {
    // Assigning something to yourself does not warrant a notification.
    const recipients = [...new Set(userIds)].filter((id) => id && id !== actorId);
    if (!recipients.length || !taskIds.length) return;

    try {
      const [tasks, users, actor] = await Promise.all([
        this.prisma.task.findMany({
          where: { id: { in: taskIds } },
          select: {
            id: true, title: true, priority: true, endDate: true, plannedEnd: true,
            project: { select: { name: true } },
          },
        }),
        this.prisma.user.findMany({
          where: { id: { in: recipients } },
          select: { id: true, firstName: true, lastName: true, email: true },
        }),
        this.prisma.user.findUnique({
          where: { id: actorId },
          select: { firstName: true, lastName: true, email: true },
        }),
      ]);

      if (!tasks.length || !users.length) return;

      const displayName = (u: { firstName?: string | null; lastName?: string | null; email?: string } | null) =>
        [u?.firstName, u?.lastName].filter(Boolean).join(' ') || u?.email || 'Someone';

      const assignedBy = displayName(actor);
      const projectName = tasks[0].project?.name ?? 'a project';
      const titles = tasks.map((t) => t.title);
      const isDigest = tasks.length > 1;

      const title = isDigest
        ? `${tasks.length} tasks assigned to you`
        : `New task assigned: ${titles[0]}`;
      const body = isDigest
        ? `${assignedBy} assigned you ${tasks.length} tasks in ${projectName}.`
        : `${assignedBy} assigned you "${titles[0]}" in ${projectName}.`;

      await Promise.all(
        users.map(async (user) => {
          const emailContent = this.emailService.buildTaskAssignedEmail({
            recipientName: user.firstName || user.email,
            taskTitles: titles,
            projectName,
            assignedBy,
            priority: isDigest ? null : tasks[0].priority,
            dueDate: isDigest ? null : (tasks[0].endDate ?? tasks[0].plannedEnd),
          });

          try {
            await this.notificationsService.send(
              user.id,
              NotificationType.TASK_ASSIGNED,
              title,
              body,
              {
                entityType: 'TASK',
                entityId: isDigest ? null : tasks[0].id,
                taskIds: tasks.map((t) => t.id),
                link: '/tasks',
              },
              true,
              emailContent,
            );
          } catch (error) {
            this.logger.error(
              `Task assignment notification to ${user.email} failed — ` +
                `${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }),
      );
    } catch (error) {
      this.logger.error(
        `Task assignment notifications could not be sent — ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // WBS / bulk Excel import, templates and export were removed from this service
  // (finding S-02): no route used them. They remain in the backend.

  async create(createTaskDto: CreateTaskDto, user: { id: string; role: string }) {
    if (!['ADMIN', 'PM', 'TL'].includes(user.role)) {
      throw new ForbiddenException('Only PMs, TLs, and Admins can create tasks');
    }

    const project = await this.prisma.project.findUnique({
      where: { id: createTaskDto.projectId },
    });

    if (!project) {
      throw new NotFoundException(`Project with ID ${createTaskDto.projectId} not found`);
    }

    if (createTaskDto.parentId) {
      const parentTask = await this.prisma.task.findUnique({
        where: { id: createTaskDto.parentId },
        select: { id: true, projectId: true, wbsLevel: true, startDate: true, endDate: true, sprintId: true },
      });
      if (!parentTask) {
        throw new NotFoundException(`Parent task with ID ${createTaskDto.parentId} not found`);
      }
      if (createTaskDto.projectId !== parentTask.projectId) {
        throw new BadRequestException('Subtask must belong to the same project as the parent task');
      }
      if (parentTask.wbsLevel === 'SUBTASK') {
        throw new BadRequestException('Cannot create subtasks under a SUBTASK-level task');
      }
      if (createTaskDto.startDate && parentTask.startDate && new Date(createTaskDto.startDate) < parentTask.startDate) {
        throw new BadRequestException(`Subtask start date cannot be before parent task start date (${parentTask.startDate.toISOString().substring(0, 10)})`);
      }
      if (createTaskDto.endDate && parentTask.endDate && new Date(createTaskDto.endDate) > parentTask.endDate) {
        throw new BadRequestException(`Subtask end date cannot exceed parent task end date (${parentTask.endDate.toISOString().substring(0, 10)})`);
      }
      if (createTaskDto.sprintId && parentTask.sprintId && createTaskDto.sprintId !== parentTask.sprintId) {
        throw new BadRequestException('Subtask must be in the same sprint as the parent task');
      }
    }

    // A Change Request belongs to the top-level task. Subtasks never carry one,
    // so skip the CR checks (and the APPROVED → IN_PROGRESS side effect) for
    // them; the value is dropped from the write further below.
    if (createTaskDto.crId && !createTaskDto.parentId) {
      const cr = await this.prisma.changeRequest.findUnique({ where: { id: createTaskDto.crId } });
      if (!cr) throw new NotFoundException(`Change Request ${createTaskDto.crId} not found`);
      if (cr.projectId !== createTaskDto.projectId) {
        throw new BadRequestException('Task projectId must match the Change Request projectId');
      }
      if (!['APPROVED', 'IN_PROGRESS'].includes(cr.status)) {
        throw new BadRequestException('Tasks can only be created against APPROVED or IN_PROGRESS Change Requests');
      }
      if (cr.status === 'APPROVED') {
        await this.prisma.changeRequest.update({ where: { id: cr.id }, data: { status: 'IN_PROGRESS' as any } });
      }
    }

    if (createTaskDto.taskTypeMasterId) {
      const taskTypeMaster = await this.prisma.taskTypeMaster.findUnique({
        where: { id: createTaskDto.taskTypeMasterId },
      });
      if (!taskTypeMaster) throw new NotFoundException(`Task type with ID ${createTaskDto.taskTypeMasterId} not found`);
      if (!taskTypeMaster.isActive) throw new BadRequestException('Selected task type is inactive');
    }

    const { skillIds, assigneeIds, ...taskData } = createTaskDto;

    if (createTaskDto.parentId) {
      // Subtasks own no Change Request, complexity or progress — the parent
      // carries those. Dropped from the write rather than force-cleared, so a
      // task written before these rules existed keeps whatever it already has.
      delete taskData.crId;
      delete taskData.phase;
      delete taskData.complexity;
      delete taskData.progressPct;

      // The subtasks together may not estimate more than the parent task.
      await this.assertSubtaskEffortWithinParent(
        createTaskDto.parentId,
        null,
        resolveEffortHours(taskData),
      );
    }

    // Multiple assignees (drawn from project allocations). Primary assigneeId is
    // kept in sync with the first entry unless one was passed explicitly.
    const uniqueAssigneeIds = assigneeIds ? [...new Set(assigneeIds)] : undefined;
    const assigneeIdsToValidate = uniqueAssigneeIds?.length
      ? uniqueAssigneeIds
      : taskData.assigneeId
        ? [taskData.assigneeId]
        : [];
    if (assigneeIdsToValidate.length) {
      await this.validateAssigneesAllocated(createTaskDto.projectId, assigneeIdsToValidate, user);
    }
    const primaryAssigneeId = taskData.assigneeId ?? uniqueAssigneeIds?.[0];

    // Derived hours/day — the estimate spread across the task's working days
    // (actual dates first, planned dates as fallback). A hand-typed value sent
    // with dailyEffortOverride=true wins over the derivation.
    const derived = await this.deriveTaskDailyEffort(taskData);
    const manualDailyEffort =
      taskData.dailyEffortOverride === true && typeof taskData.dailyEffort === 'number'
        ? taskData.dailyEffort
        : null;

    const task = await this.prisma.task.create({
      data: {
        ...taskData,
        dailyEffort: manualDailyEffort ?? derived.dailyEffort,
        dailyEffortOverride: manualDailyEffort != null,
        workingDays: derived.workingDays,
        assigneeId: primaryAssigneeId,
        createdById: user.id,
        startDate: taskData.startDate ? new Date(taskData.startDate) : undefined,
        endDate: taskData.endDate ? new Date(taskData.endDate) : undefined,
        plannedStart: taskData.plannedStart ? new Date(taskData.plannedStart) : undefined,
        plannedEnd: taskData.plannedEnd ? new Date(taskData.plannedEnd) : undefined,
        ...(skillIds?.length
          ? { skills: { create: skillIds.map((skillId) => ({ skillId })) } }
          : {}),
        ...(uniqueAssigneeIds?.length
          ? { taskAssignees: { create: uniqueAssigneeIds.map((userId) => ({ userId })) } }
          : {}),
      },
      include: {
        skills: { include: { skill: true } },
        assignee: { select: { id: true, firstName: true, lastName: true } },
        taskAssignees: { select: { user: { select: { id: true, firstName: true, lastName: true } } } },
        changeRequest: { select: { id: true, crCode: true, status: true } },
        taskTypeMaster: { select: { id: true, name: true } },
      },
    });

    await this.prisma.auditLog.create({
      data: {
        action: 'CREATE',
        module: 'TASKS',
        entityId: task.id,
        userId: user.id,
        after: this.serializeTaskSnapshot(task),
      },
    }).catch(() => {});

    await this.notifyAssignees(
      [task.id],
      [primaryAssigneeId, ...(uniqueAssigneeIds ?? [])].filter(Boolean) as string[],
      user.id,
    );

    return task;
  }

  // Ensure each user is an allocated resource on the project before assigning.
  private async validateAssigneesAllocated(
    projectId: string,
    userIds: string[],
    _actor?: { id: string; role: string },
  ) {
    if (!userIds.length) return;
    const userWhere: any = { isActive: true };
    const allocations = await this.prisma.allocation.findMany({
      where: { projectId, userId: { in: userIds }, user: userWhere },
      select: { userId: true },
    });
    const allocated = new Set(allocations.map((a) => a.userId));
    const missing = userIds.filter((uid) => !allocated.has(uid));
    if (missing.length) {
      throw new BadRequestException(
        `User(s) not allocated to this project cannot be assigned: ${missing.join(', ')}`,
      );
    }
  }

  // ── Daily-effort derivation ───────────────────────────────────────────────
  // `dailyEffort` (hours per working day) spreads a task's effort across the
  // working days between its dates. Working days are Mon–Fri minus global,
  // non-optional public holidays — see daily-effort.util.ts.

  /** Holiday dates (`YYYY-MM-DD`) in [from, to] that push work off a weekday. */
  private async loadHolidayDates(from: Date, to: Date): Promise<Set<string>> {
    const holidays = await this.prisma.publicHoliday.findMany({
      where: { date: { gte: from, lte: to }, isOptional: false, isGlobal: true },
      select: { date: true },
    });
    return new Set(holidays.map((h) => h.date.toISOString().slice(0, 10)));
  }

  /** One holiday query covering every window — imports call this once per file. */
  private async loadHolidayDatesForWindows(
    windows: { start: Date | null | undefined; end: Date | null | undefined }[],
  ): Promise<Set<string>> {
    const valid = windows.filter((w): w is { start: Date; end: Date } => !!w.start && !!w.end);
    if (!valid.length) return new Set();
    let from = valid[0].start;
    let to = valid[0].end;
    for (const w of valid) {
      if (w.start < from) from = w.start;
      if (w.end > to) to = w.end;
    }
    return this.loadHolidayDates(from, to);
  }

  /** Derived fields for a task write; nulls when effort/dates can't produce a value. */
  private dailyEffortFields(
    effort: number | null | undefined,
    start: Date | null | undefined,
    end: Date | null | undefined,
    holidayDates: Set<string>,
  ): { dailyEffort: number | null; workingDays: number | null } {
    const derived = deriveDailyEffort(effort, start, end, holidayDates);
    return { dailyEffort: derived?.dailyEffort ?? null, workingDays: derived?.workingDays ?? null };
  }

  /** Effort/date fallback chain plus one holiday load, for a single create/update. */
  private async deriveTaskDailyEffort(input: {
    estimatedEffort?: number | null;
    plannedHours?: number | null;
    startDate?: Date | string | null;
    endDate?: Date | string | null;
    plannedStart?: Date | string | null;
    plannedEnd?: Date | string | null;
  }): Promise<{ dailyEffort: number | null; workingDays: number | null }> {
    const effort =
      input.estimatedEffort && input.estimatedEffort > 0 ? input.estimatedEffort : input.plannedHours;
    const start = this.asDate(input.startDate ?? input.plannedStart ?? null);
    const end = this.asDate(input.endDate ?? input.plannedEnd ?? null);
    if (effort == null || effort <= 0 || !start || !end) {
      return { dailyEffort: null, workingDays: null };
    }
    const holidayDates = await this.loadHolidayDates(start, end);
    return this.dailyEffortFields(effort, start, end, holidayDates);
  }

  /** Coerce a DTO Date/ISO string into a valid Date, else null. */
  private asDate(value: Date | string | null | undefined): Date | null {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  // ── Subtask rules ─────────────────────────────────────────────────────────
  // A subtask may not estimate more than its parent task, and carries no Change
  // Request, complexity or progress of its own (see subtask-rules.util.ts).
  // Everything here is "ignore, don't clear": a value already stored on a task
  // is never overwritten by these rules, so nothing that predates them is
  // touched — they only shape what new writes are allowed to do.

  /**
   * Reject a subtask whose effort would push the subtasks past the parent's own
   * estimate. `subtaskId` is the row being saved (null on create) and is left
   * out of the sibling total so an edit doesn't count itself twice. Only called
   * when an effort value is actually being written, so editing any other field
   * on a legacy subtask that already exceeds its parent still succeeds.
   */
  private async assertSubtaskEffortWithinParent(
    parentId: string,
    subtaskId: string | null,
    incomingEffortHours: number | null,
  ): Promise<void> {
    const [parent, siblings] = await Promise.all([
      this.prisma.task.findUnique({
        where: { id: parentId },
        select: { estimatedEffort: true, plannedHours: true },
      }),
      this.prisma.task.findMany({
        where: { parentId, ...(subtaskId ? { NOT: { id: subtaskId } } : {}) },
        select: { estimatedEffort: true, plannedHours: true },
      }),
    ]);
    // A parent that doesn't exist is reported by the caller's own validation.
    if (!parent) return;

    const result = checkSubtaskEffortCeiling({
      parentEffort: resolveEffortHours(parent),
      siblingTotal: sumEffortHours(siblings),
      incomingEffort: incomingEffortHours,
    });
    if (!result.over) return;

    const incoming = result.total - result.siblingTotal;
    throw new BadRequestException(
      `Subtask estimates cannot exceed the parent task estimate — parent ${formatHours(result.ceiling as number)}h, ` +
        `existing subtasks ${formatHours(result.siblingTotal)}h, this subtask ${formatHours(incoming)}h ` +
        `(total ${formatHours(result.total)}h).`,
    );
  }

  /** Tasks a non-admin user is personally involved in. */
  private ownTaskConditions(userId: string): any[] {
    return [
      { createdById: userId },
      { assigneeId: userId },
      { taskAssignees: { some: { userId } } },
      { subTasks: { some: { assigneeId: userId } } },
      { subTasks: { some: { taskAssignees: { some: { userId } } } } },
    ];
  }

  /** Where-clause for the tasks a user may see (used to authorise parentId listings). */
  private taskVisibilityWhere(user: { id: string; role: string }): any {
    if (user.role === 'ADMIN') return {};
    const own = this.ownTaskConditions(user.id);
    if (['PM', 'TL'].includes(user.role)) {
      return { OR: [...own, { project: projectAccessWhere(user) }] };
    }
    return { OR: own };
  }

  /**
   * Who may change or delete a task (finding F-02): an admin, the PM of the task's
   * project, the task creator, or — for updates only — one of its assignees.
   */
  private async assertCanModifyTask(
    id: string,
    actor: { id: string; role: string } | undefined,
    action: 'update' | 'delete',
  ) {
    if (!actor?.id) throw new ForbiddenException('You cannot modify this task');

    const task = await this.prisma.task.findUnique({
      where: { id },
      select: {
        createdById: true,
        assigneeId: true,
        project: { select: { pmId: true } },
        taskAssignees: { select: { userId: true } },
      },
    });
    if (!task) throw new NotFoundException(`Task with ID ${id} not found`);
    if (actor.role === 'ADMIN') return;

    const isPm = task.project?.pmId === actor.id;
    const isCreator = task.createdById === actor.id;
    const isAssignee =
      task.assigneeId === actor.id || task.taskAssignees.some((ta) => ta.userId === actor.id);

    const allowed = action === 'delete' ? isPm || isCreator : isPm || isCreator || isAssignee;
    if (!allowed) {
      throw new ForbiddenException(
        action === 'delete'
          ? 'Only the task creator, the project PM or an admin can delete this task'
          : 'You can only update tasks you created, are assigned to or manage',
      );
    }
  }

  /**
   * Milestone, change request, sprint and predecessor must belong to the task's project
   * (finding N-04). Checks the value being set, or the current value when the task moves
   * to another project, so no link to a foreign project's record can remain.
   */
  private async assertReferencesInProject(
    projectId: string,
    oldTask: any,
    dto: { milestoneId?: string | null; crId?: string | null; sprintId?: string | null; predecessorId?: string | null; projectId?: string },
  ) {
    const moved = projectId !== oldTask.projectId;
    const effective = (key: 'milestoneId' | 'crId' | 'sprintId' | 'predecessorId') =>
      dto[key] !== undefined ? dto[key] : moved ? oldTask[key] ?? null : undefined;

    const checks: { id: string | null | undefined; label: string; load: (id: string) => Promise<{ projectId: string } | null> }[] = [
      { id: effective('milestoneId'), label: 'Milestone', load: (rid) => this.prisma.milestone.findUnique({ where: { id: rid }, select: { projectId: true } }) },
      { id: effective('crId'), label: 'Change request', load: (rid) => this.prisma.changeRequest.findUnique({ where: { id: rid }, select: { projectId: true } }) },
      { id: effective('sprintId'), label: 'Sprint', load: (rid) => this.prisma.sprint.findUnique({ where: { id: rid }, select: { projectId: true } }) },
      { id: effective('predecessorId'), label: 'Predecessor task', load: (rid) => this.prisma.task.findUnique({ where: { id: rid }, select: { projectId: true } }) },
    ];

    for (const check of checks) {
      if (!check.id) continue;
      const record = await check.load(check.id);
      if (!record) throw new NotFoundException(`${check.label} not found`);
      if (record.projectId !== projectId) {
        throw new BadRequestException(`${check.label} must belong to the same project as the task`);
      }
    }
  }

  /**
   * projectId / parentId changes (finding F-02): a task may only move into a project the
   * caller is involved in, and only under a parent task of that same project.
   */
  private async assertHierarchyChangeAllowed(
    id: string,
    oldTask: { projectId: string; parentId: string | null },
    dto: { projectId?: string; parentId?: string | null },
    actor: { id: string; role: string },
  ) {
    const targetProjectId = dto.projectId ?? oldTask.projectId;

    if (dto.projectId !== undefined && dto.projectId !== oldTask.projectId) {
      const project = await this.prisma.project.findFirst({
        where: { id: dto.projectId, ...(projectAccessWhere(actor) ?? {}) },
        select: { id: true },
      });
      if (!project) throw new ForbiddenException('You cannot move a task into that project');
    }

    if (dto.parentId !== undefined && dto.parentId !== null && dto.parentId !== oldTask.parentId) {
      if (dto.parentId === id) throw new BadRequestException('A task cannot be its own parent');
      const parent = await this.prisma.task.findUnique({
        where: { id: dto.parentId },
        select: { projectId: true },
      });
      if (!parent) throw new NotFoundException('Parent task not found');
      if (parent.projectId !== targetProjectId) {
        throw new BadRequestException('The parent task must belong to the same project');
      }
    }
  }

  /**
   * Shared scoping for the task list — used by both the board fetch and the
   * Excel export, so an export can never surface a task the board wouldn't
   * have shown. Returns `null` when scoping resolves to "no tasks" (e.g. a
   * PM/TL with no projects) rather than an empty-result marker mixed into
   * the where clause.
   */
  private async buildTaskListWhere(
    user: { id: string; role: string },
    projectId?: string,
    milestoneId?: string,
    assigneeId?: string,
    status?: string,
    crId?: string,
    parentId?: string,
  ) {
    const where: any = {
      projectId: projectId || undefined,
      milestoneId: milestoneId || undefined,
      assigneeId: assigneeId || undefined,
      status: status || undefined,
      crId: crId || undefined,
      parentId: parentId || undefined,
    };

    // Scoping applies to every query, including parentId (finding F-02).
    if (user.role === 'ADMIN') {
      // ADMIN sees everything — no additional filtering needed.
      return where;
    }

    if (parentId) {
      // Subtasks of a parent: listed in full when the caller can see the parent task.
      const visibleParent = await this.prisma.task.findFirst({
        where: { id: parentId, ...this.taskVisibilityWhere(user) },
        select: { id: true },
      });
      return visibleParent ? where : null;
    }

    if (['PM', 'TL'].includes(user.role)) {
      // PM / TL: tasks in projects they are involved in (PM of, creator of, or allocated
      // to). A requested projectId must be one of those projects.
      const accessibleProject = projectAccessWhere(user);
      if (projectId) {
        const allowed = await this.prisma.project.findFirst({
          where: { id: projectId, ...accessibleProject },
          select: { id: true },
        });
        if (!allowed) return null;
      } else {
        const userProjects = await this.prisma.project.findMany({
          where: accessibleProject,
          select: { id: true },
        });
        const projectIds = userProjects.map((p) => p.id);
        // If the user has no projects, return an empty result set.
        if (projectIds.length === 0) {
          return null;
        }
        where.projectId = { in: projectIds };
      }
    } else {
      // Regular users (USER, FREELANCER, HR): show tasks they created, tasks
      // they're assigned to (primary or additional assignee), OR parent tasks that
      // have subtasks assigned to them.
      delete where.assigneeId;
      where.OR = this.ownTaskConditions(user.id);
    }

    return where;
  }

  async findAll(user: { id: string; role: string }, projectId?: string, milestoneId?: string, assigneeId?: string, status?: string, crId?: string, parentId?: string) {
    const where = await this.buildTaskListWhere(user, projectId, milestoneId, assigneeId, status, crId, parentId);
    if (!where) return [];

    return this.prisma.task.findMany({
      where,
      include: {
        subTasks: { select: { id: true, title: true, status: true, assigneeId: true } },
        assignee: { select: { id: true, firstName: true, lastName: true } },
        taskAssignees: { select: { user: { select: { id: true, firstName: true, lastName: true } } } },
        milestone: { select: { id: true, name: true } },
        changeRequest: { select: { id: true, crCode: true, status: true } },
        taskTypeMaster: { select: { id: true, name: true } },
        parent: { select: { id: true, title: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findAllForPmTl(user: { id: string; role: string }, projectId?: string) {
    const include = {
      subTasks: { select: { id: true, title: true, status: true, assigneeId: true } },
      assignee: { select: { id: true, firstName: true, lastName: true, email: true } },
      taskAssignees: { select: { user: { select: { id: true, firstName: true, lastName: true, email: true } } } },
      createdBy: { select: { id: true, firstName: true, lastName: true, email: true } },
      milestone: { select: { id: true, name: true } },
      changeRequest: { select: { id: true, crCode: true, status: true } },
      taskTypeMaster: { select: { id: true, name: true } },
    };

    // Specific project selected — return all tasks for that project.
    if (projectId) {
      return this.prisma.task.findMany({
        where: { projectId },
        include,
        orderBy: { createdAt: 'desc' },
      });
    }

    // "All Projects" — scope to connected projects + personally created/assigned tasks.
    const userProjects = await this.prisma.project.findMany({
      where: {
        OR: [
          { pmId: user.id },
          { createdById: user.id },
          { allocations: { some: { userId: user.id } } },
        ],
      },
      select: { id: true },
    });
    const projectIds = userProjects.map((p) => p.id);

    return this.prisma.task.findMany({
      where: {
        OR: [
          ...(projectIds.length ? [{ projectId: { in: projectIds } }] : []),
          { createdById: user.id },
          { assigneeId: user.id },
          { taskAssignees: { some: { userId: user.id } } },
        ],
      },
      include,
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(id: string) {
    const [task, auditLogs] = await Promise.all([
      this.prisma.task.findUnique({
        where: { id },
        include: {
          subTasks: true,
          parent: { select: { id: true, title: true } },
          project: { select: { id: true, name: true, type: true } },
          assignee: { select: { id: true, firstName: true, lastName: true, email: true } },
          taskAssignees: { select: { user: { select: { id: true, firstName: true, lastName: true, email: true } } } },
          createdBy: { select: { id: true, firstName: true, lastName: true, email: true } },
          skills: { include: { skill: true } },
          milestone: true,
          predecessor: { select: { id: true, title: true } },
          changeRequest: { select: { id: true, crCode: true, status: true } },
          taskTypeMaster: { select: { id: true, name: true } },
        },
      }),
      this.prisma.auditLog.findMany({
        where: { entityId: id, module: 'TASKS' },
        include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } },
        orderBy: { createdAt: 'desc' },
        take: 30,
      }),
    ]);

    if (!task) throw new NotFoundException(`Task with ID ${id} not found`);
    return { ...task, auditLogs };
  }

  async update(id: string, updateTaskDto: UpdateTaskDto, actor?: { id: string; role: string }) {
    await this.assertCanModifyTask(id, actor, 'update');
    const oldTask = await this.findOne(id);

    const dto = updateTaskDto as any;
    await this.assertHierarchyChangeAllowed(id, oldTask, dto, actor!);
    const targetProjectId: string = dto.projectId ?? oldTask.projectId;
    await this.assertReferencesInProject(targetProjectId, oldTask, dto);

    if (dto.status === 'COMPLETED') {
      const pendingSubtasks = (oldTask.subTasks ?? []).filter((st: any) => st.status !== 'COMPLETED');
      if (pendingSubtasks.length > 0) {
        throw new BadRequestException(
          `Cannot complete task: ${pendingSubtasks.length} subtask${pendingSubtasks.length !== 1 ? 's are' : ' is'} still pending.`
        );
      }

      const linkedCr = (oldTask as any).changeRequest;
      if (linkedCr && linkedCr.status !== CRStatus.CLOSED) {
        throw new BadRequestException(
          `Cannot complete task: linked Change Request ${linkedCr.crCode} must be closed first (current status: ${(linkedCr.status as string).replace('_', ' ')}).`
        );
      }
    }

    const effectiveParentId = dto.parentId ?? oldTask.parentId;
    if (effectiveParentId && (dto.startDate !== undefined || dto.endDate !== undefined || dto.sprintId !== undefined)) {
      const parent = await this.prisma.task.findUnique({
        where: { id: effectiveParentId },
        select: { startDate: true, endDate: true, sprintId: true, wbsLevel: true },
      });
      if (parent) {
        const newStart = dto.startDate ? new Date(dto.startDate) : (oldTask.startDate ?? null);
        const newEnd   = dto.endDate   ? new Date(dto.endDate)   : (oldTask.endDate   ?? null);
        if (newStart && parent.startDate && newStart < parent.startDate) {
          throw new BadRequestException(`Subtask start date cannot be before parent task start date (${parent.startDate.toISOString().substring(0, 10)})`);
        }
        if (newEnd && parent.endDate && newEnd > parent.endDate) {
          throw new BadRequestException(`Subtask end date cannot exceed parent task end date (${parent.endDate.toISOString().substring(0, 10)})`);
        }
        if (dto.sprintId && parent.sprintId && dto.sprintId !== parent.sprintId) {
          throw new BadRequestException('Subtask must be in the same sprint as the parent task');
        }
      }
    }

    if (dto.predecessorId) {
      if (dto.predecessorId === id) {
        throw new BadRequestException('A task cannot be its own predecessor');
      }
      await this.checkCircularDependency(id, dto.predecessorId);
    }

    const { skillIds, assigneeIds, ...taskData } = dto as { skillIds?: string[]; assigneeIds?: string[] } & Record<string, any>;

    // dailyEffort/workingDays are server-derived; a hand-typed value only lands
    // when the client flags it with dailyEffortOverride (handled below).
    delete taskData.dailyEffort;
    delete taskData.workingDays;
    delete taskData.dailyEffortOverride;

    if (effectiveParentId) {
      // Subtasks own no Change Request, complexity or progress — ignored on
      // write and never cleared, so a subtask that already stores them keeps
      // doing so; only the parent task carries that information now.
      delete taskData.crId;
      delete taskData.phase;
      delete taskData.complexity;
      delete taskData.progressPct;
    }

    // Snapshot the assignee set BEFORE the update so only people newly added get
    // notified. Without this diff, every unrelated edit would re-mail everyone
    // already on the task.
    const previousAssigneeIds = new Set(
      [
        oldTask.assigneeId,
        ...(oldTask.taskAssignees ?? []).map((ta: any) => ta.user.id),
      ].filter(Boolean) as string[],
    );

    if (skillIds !== undefined) {
      await this.prisma.taskSkill.deleteMany({ where: { taskId: id } });
      if (skillIds.length > 0) {
        await this.prisma.taskSkill.createMany({
          data: skillIds.map((skillId: string) => ({ taskId: id, skillId })),
        });
      }
    }

    // Replace the assignee set when assigneeIds is provided; keep primary in sync.
    if (assigneeIds !== undefined) {
      const uniqueAssigneeIds = [...new Set(assigneeIds)];
      await this.validateAssigneesAllocated(targetProjectId, uniqueAssigneeIds, actor);
      await this.prisma.taskAssignee.deleteMany({ where: { taskId: id } });
      if (uniqueAssigneeIds.length > 0) {
        await this.prisma.taskAssignee.createMany({
          data: uniqueAssigneeIds.map((userId) => ({ taskId: id, userId })),
        });
      }
      // Sync primary unless an explicit assigneeId was also sent in this update.
      if (taskData.assigneeId === undefined) {
        taskData.assigneeId = uniqueAssigneeIds[0] ?? null;
      }
    } else if (taskData.assigneeId !== undefined && taskData.assigneeId) {
      await this.validateAssigneesAllocated(targetProjectId, [taskData.assigneeId], actor);
    } else if (targetProjectId !== oldTask.projectId) {
      // Moved without new assignees: the current ones must be on the new project (N-04).
      const current = [
        ...(taskData.assigneeId === null ? [] : [oldTask.assigneeId]),
        ...((oldTask as any).taskAssignees ?? []).map((ta: any) => ta.user?.id),
      ].filter(Boolean) as string[];
      await this.validateAssigneesAllocated(targetProjectId, [...new Set(current)], actor);
    }

    // Daily effort: a flagged hand-typed value is stored as-is (its working-day
    // window refreshes when dates change). Otherwise the auto value recomputes
    // when its inputs change or when the client explicitly turns the override
    // off — a status-only move never touches it.
    const effortInputKeys = ['estimatedEffort', 'plannedHours', 'startDate', 'endDate', 'plannedStart', 'plannedEnd'];
    const inputsChanged = effortInputKeys.some((key) => dto[key] !== undefined);
    const pick = (key: string) => (dto[key] !== undefined ? dto[key] : (oldTask as any)[key]);
    const effectiveWindow = () => ({
      estimatedEffort: pick('estimatedEffort'),
      plannedHours: pick('plannedHours'),
      startDate: pick('startDate'),
      endDate: pick('endDate'),
      plannedStart: pick('plannedStart'),
      plannedEnd: pick('plannedEnd'),
    });
    const manualDailyEffort =
      dto.dailyEffortOverride === true && typeof dto.dailyEffort === 'number'
        ? dto.dailyEffort
        : undefined;

    if (manualDailyEffort !== undefined) {
      taskData.dailyEffort = manualDailyEffort;
      taskData.dailyEffortOverride = true;
      if (inputsChanged) {
        taskData.workingDays = (await this.deriveTaskDailyEffort(effectiveWindow())).workingDays;
      }
    } else if (dto.dailyEffortOverride === false || inputsChanged) {
      const derived = await this.deriveTaskDailyEffort(effectiveWindow());
      taskData.dailyEffort = derived.dailyEffort;
      taskData.workingDays = derived.workingDays;
      taskData.dailyEffortOverride = false;
    }

    // Subtask effort ceiling — only re-checked when an effort value is being
    // written or the task is being re-parented, so unrelated edits to a subtask
    // that already exceeds its parent keep working.
    if (
      effectiveParentId &&
      (dto.estimatedEffort !== undefined || dto.plannedHours !== undefined || dto.parentId !== undefined)
    ) {
      await this.assertSubtaskEffortWithinParent(
        effectiveParentId,
        id,
        resolveEffortHours({ estimatedEffort: pick('estimatedEffort'), plannedHours: pick('plannedHours') }),
      );
    }

    const updatedTask = await this.prisma.task.update({
      where: { id },
      data: {
        ...taskData,
        startDate: taskData.startDate ? new Date(taskData.startDate as string) : undefined,
        endDate: taskData.endDate ? new Date(taskData.endDate as string) : undefined,
        plannedStart: taskData.plannedStart ? new Date(taskData.plannedStart as string) : undefined,
        plannedEnd: taskData.plannedEnd ? new Date(taskData.plannedEnd as string) : undefined,
      },
      include: {
        skills: { include: { skill: true } },
        assignee: { select: { id: true, firstName: true, lastName: true } },
        taskAssignees: { select: { user: { select: { id: true, firstName: true, lastName: true } } } },
        changeRequest: { select: { id: true, crCode: true, status: true } },
        taskTypeMaster: { select: { id: true, name: true } },
      },
    });

    // Build before/after from only the fields that were sent in the DTO
    const before: Record<string, any> = {};
    const after: Record<string, any> = {};
    for (const [key, newVal] of Object.entries(taskData)) {
      if (newVal === undefined) continue;
      const oldVal = (oldTask as any)[key];
      // Store assignee name instead of ID
      if (key === 'assigneeId') {
        before['assignee'] = this.resolveAssigneeName(oldTask, oldVal ?? null);
        after['assignee'] = this.resolveAssigneeName(updatedTask, newVal as string ?? null);
        continue;
      }
      before[key] = oldVal instanceof Date ? oldVal.toISOString().substring(0, 10) : (oldVal ?? null);
      after[key] = newVal instanceof Date ? (newVal as Date).toISOString().substring(0, 10) : (newVal ?? null);
    }

    await this.prisma.auditLog.create({
      data: {
        action: 'UPDATE',
        module: 'TASKS',
        entityId: id,
        userId: actor?.id || null,
        before,
        after,
      },
    }).catch(() => {});

    if (actor?.id) {
      const currentAssigneeIds = [
        updatedTask.assigneeId,
        ...(updatedTask.taskAssignees ?? []).map((ta) => ta.user.id),
      ].filter(Boolean) as string[];
      const newlyAssigned = currentAssigneeIds.filter((uid) => !previousAssigneeIds.has(uid));
      await this.notifyAssignees([id], newlyAssigned, actor.id);
    }

    return updatedTask;
  }

  async updateProgress(taskId: string, progressPct: number, userId?: string) {
    if (progressPct < 0 || progressPct > 100) {
      throw new BadRequestException('progressPct must be between 0 and 100');
    }
    const oldTask = await this.prisma.task.findUnique({ where: { id: taskId }, select: { id: true, parentId: true, progressPct: true } });
    if (!oldTask) {
      throw new NotFoundException(`Task with ID ${taskId} not found`);
    }
    // Progress is a property of the parent task — subtasks carry none (see
    // subtask-rules.util.ts) and there is no longer a roll-up to feed.
    if (oldTask.parentId) {
      throw new BadRequestException('Progress is tracked on the parent task — update the parent task instead.');
    }
    const task = await this.prisma.task.update({
      where: { id: taskId },
      data: { progressPct },
      select: { id: true, parentId: true, progressPct: true },
    });
    await this.prisma.auditLog.create({
      data: {
        action: 'UPDATE',
        module: 'TASKS',
        entityId: taskId,
        userId: userId || null,
        before: { progressPct: oldTask?.progressPct ?? null },
        after: { progressPct },
      },
    }).catch(() => {});
    return task;
  }

  async getCriticalPath(projectId: string) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { endDate: true },
    });
    if (!project) throw new NotFoundException(`Project ${projectId} not found`);

    const where: any = {
      projectId,
      OR: [
        { isCritical: true },
        ...(project.endDate ? [{ endDate: project.endDate }] : []),
      ],
    };

    return this.prisma.task.findMany({
      where,
      include: {
        assignee: { select: { id: true, firstName: true, lastName: true } },
        subTasks: { select: { id: true, title: true, progressPct: true } },
      },
      orderBy: { startDate: 'asc' },
    });
  }

  private async checkCircularDependency(taskId: string, predecessorId: string) {
    let currentPredecessorId = predecessorId;
    const visited = new Set<string>();

    while (currentPredecessorId) {
      if (currentPredecessorId === taskId) {
        throw new BadRequestException('Circular dependency detected in task links');
      }
      if (visited.has(currentPredecessorId)) break; // Safety break
      visited.add(currentPredecessorId);

      const predecessor = await this.prisma.task.findUnique({
        where: { id: currentPredecessorId },
        select: { predecessorId: true }
      });

      if (!predecessor || !predecessor.predecessorId) break;
      currentPredecessorId = predecessor.predecessorId;
    }
  }

  async remove(id: string, actor?: { id: string; role: string }) {
    await this.assertCanModifyTask(id, actor, 'delete');
    const userId = actor?.id;
    const task = await this.findOne(id);
    await this.prisma.auditLog.create({
      data: {
        action: 'DELETE',
        module: 'TASKS',
        entityId: id,
        userId: userId || null,
        before: this.serializeTaskSnapshot(task),
      },
    }).catch(() => {});
    return this.prisma.task.delete({ where: { id } });
  }

  private serializeTaskSnapshot(task: any): Record<string, any> {
    const assigneeName = task.assignee
      ? `${task.assignee.firstName ?? ''} ${task.assignee.lastName ?? ''}`.trim() || null
      : null;
    return {
      title: task.title,
      status: task.status,
      priority: task.priority,
      taskType: task.taskType ?? null,
      assignee: assigneeName ?? task.assigneeId ?? null,
      estimatedEffort: task.estimatedEffort ?? null,
      startDate: task.startDate instanceof Date ? task.startDate.toISOString().substring(0, 10) : (task.startDate ?? null),
      endDate: task.endDate instanceof Date ? task.endDate.toISOString().substring(0, 10) : (task.endDate ?? null),
      progressPct: task.progressPct ?? 0,
      crId: task.crId ?? null,
      phase: task.phase ?? null,
    };
  }

  private resolveAssigneeName(task: any, fallbackId: string | null): string | null {
    if (task?.assignee) {
      return `${task.assignee.firstName ?? ''} ${task.assignee.lastName ?? ''}`.trim() || fallbackId;
    }
    return fallbackId;
  }

}
