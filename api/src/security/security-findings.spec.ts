/**
 * Regression tests for the TickTrack security findings (assessment of 10 December 2026).
 * Each block names the finding it guards. Prisma is mocked: these tests check the
 * authorisation decisions, not the database.
 */
import 'reflect-metadata';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as bcrypt from 'bcrypt';

import { ListsService } from '../lists/lists.service';
import { TasksService } from '../tasks/tasks.service';
import { TimesheetsService } from '../timesheets/timesheets.service';
import { AuthService, hashToken } from '../auth/auth.service';
import { isLoginLocked, MAX_FAILED_LOGINS } from '../auth/lockout';
import { TokenRevocationService } from '../auth/token-revocation.service';
import { RolesGuard, PermissionsGuard } from '../auth/guards/rbac.guard';
import { redactAndCap, redactSensitive, REDACTED, sanitizeLogText } from '../common/redact';
import { detectAllowedType } from '../files/file-types';
import { AppCrashLogsService } from '../app-crash-logs/app-crash-logs.service';
import { SensitiveDataInterceptor } from '../common/interceptors/sensitive-data.interceptor';

const mockFn = () => jest.fn();

describe('F-01 lists never delete project data', () => {
  const prisma: any = {
    project: { findMany: jest.fn().mockResolvedValue([]), delete: mockFn() },
    task: { deleteMany: mockFn() },
    allocation: { deleteMany: mockFn() },
    milestone: { deleteMany: mockFn() },
    risk: { deleteMany: mockFn() },
    issue: { deleteMany: mockFn() },
    timesheetEntry: { deleteMany: mockFn() },
  };
  const service = new ListsService(prisma);

  it('DELETE /lists/:id only hides the list for the caller', async () => {
    await expect(service.remove('project-uuid', { id: 'freelancer' })).resolves.toEqual({ success: true });
    expect(prisma.project.delete).not.toHaveBeenCalled();
    for (const model of ['task', 'allocation', 'milestone', 'risk', 'issue', 'timesheetEntry']) {
      expect(prisma[model].deleteMany).not.toHaveBeenCalled();
    }
  });

  it('GET /lists only returns projects the user is involved in', async () => {
    await service.findAll({ id: 'u1', role: 'USER' });
    const where = prisma.project.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      OR: [{ pmId: 'u1' }, { createdById: 'u1' }, { allocations: { some: { userId: 'u1' } } }],
    });
  });

  it('caps custom lists per user', async () => {
    const svc = new ListsService(prisma);
    for (let i = 0; i < 50; i++) await svc.create({ name: `L${i}` }, { id: 'u1' });
    await expect(svc.create({ name: 'one too many' }, { id: 'u1' })).rejects.toThrow();
  });
});

describe('F-02 task update / delete authorisation', () => {
  const task = {
    createdById: 'creator',
    assigneeId: 'assignee',
    project: { pmId: 'pm' },
    taskAssignees: [{ userId: 'extra-assignee' }],
  };
  const makeService = () => {
    const prisma: any = {
      task: { findUnique: jest.fn().mockResolvedValue(task), delete: mockFn() },
      auditLog: { create: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]) },
    };
    return { prisma, service: new TasksService(prisma, {} as any, {} as any) };
  };

  it('refuses an unrelated user on PATCH', async () => {
    const { service } = makeService();
    await expect(service.update('t1', { status: 'WIP' } as any, { id: 'stranger', role: 'USER' }))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses an unrelated user on DELETE and deletes nothing', async () => {
    const { service, prisma } = makeService();
    await expect(service.remove('t1', { id: 'stranger', role: 'FREELANCER' }))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.task.delete).not.toHaveBeenCalled();
  });

  it('refuses an assignee on DELETE (only creator, PM or admin may delete)', async () => {
    const { service } = makeService();
    await expect(service.remove('t1', { id: 'assignee', role: 'USER' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([
    ['creator', 'USER'],
    ['pm', 'PM'],
    ['anyone', 'ADMIN'],
  ])('allows %s (%s) to delete', async (id, role) => {
    const { service, prisma } = makeService();
    prisma.task.findUnique
      .mockResolvedValueOnce(task) // authorisation lookup
      .mockResolvedValueOnce({ ...task, id: 't1', subTasks: [] }); // findOne
    await service.remove('t1', { id, role });
    expect(prisma.task.delete).toHaveBeenCalledWith({ where: { id: 't1' } });
  });

  it('GET /tasks?parentId= returns nothing when the parent is not visible', async () => {
    const prisma: any = {
      task: { findFirst: jest.fn().mockResolvedValue(null), findMany: mockFn() },
    };
    const service = new TasksService(prisma, {} as any, {} as any);
    await expect(service.findAll({ id: 'u1', role: 'USER' }, undefined, undefined, undefined, undefined, undefined, 'parent'))
      .resolves.toEqual([]);
    expect(prisma.task.findMany).not.toHaveBeenCalled();
  });

  it('GET /tasks?projectId= returns nothing to a PM who is not on that project', async () => {
    const prisma: any = {
      project: { findFirst: jest.fn().mockResolvedValue(null) },
      task: { findMany: mockFn() },
    };
    const service = new TasksService(prisma, {} as any, {} as any);
    await expect(service.findAll({ id: 'pm2', role: 'PM' }, 'other-project')).resolves.toEqual([]);
    expect(prisma.task.findMany).not.toHaveBeenCalled();
  });
});

describe('F-03 timesheet ownership', () => {
  const build = (prisma: any) =>
    new TimesheetsService(
      prisma,
      { getNumber: jest.fn().mockRejectedValue(new Error('unset')) } as any,
      {} as any,
      {
        getDataScope: jest.fn().mockResolvedValue('OWN'),
        resolveAllowedUserIds: jest.fn().mockImplementation(async (id: string) => [id]),
      } as any,
      {} as any,
      {} as any,
    );

  it('POST /timesheets/weekly uses the caller, not the userId in the body', async () => {
    const prisma: any = {
      timesheet: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({}) },
    };
    const monday = new Date();
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    await build(prisma).getOrCreateWeekly(
      { userId: 'victim', startDate: monday.toISOString(), endDate: monday.toISOString() },
      'caller',
    );
    expect(prisma.timesheet.findUnique.mock.calls[0][0].where.user_week.userId).toBe('caller');
    expect(prisma.timesheet.create.mock.calls[0][0].data.userId).toBe('caller');
  });

  it("GET /timesheets/:id refuses another user's timesheet", async () => {
    const prisma: any = {
      timesheet: { findUnique: jest.fn().mockResolvedValue({ id: 'ts', userId: 'victim', approverId: null, entries: [] }) },
    };
    await expect(build(prisma).findOne('ts', { id: 'attacker', role: 'USER' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("DELETE /timesheets/entry/:id refuses another user's entry and deletes nothing", async () => {
    const prisma: any = {
      timesheetEntry: {
        findUnique: jest.fn().mockResolvedValue({ id: 'e1', timesheet: { userId: 'victim', status: 'DRAFT' } }),
        delete: mockFn(),
      },
    };
    await expect(build(prisma).removeEntry('e1', { id: 'attacker', role: 'USER' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.timesheetEntry.delete).not.toHaveBeenCalled();
  });

  it("POST /timesheets/:id/entry refuses another user's timesheet", async () => {
    const prisma: any = {
      timesheet: { findUnique: jest.fn().mockResolvedValue({ id: 'ts', userId: 'victim', status: 'DRAFT' }) },
    };
    await expect(
      build(prisma).addEntry('ts', { projectId: 'p', hours: 1, date: new Date().toISOString() } as any, 'USER', 'attacker'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('F-04 credentials never reach stored logs', () => {
  it('redacts passwords and tokens at any depth', () => {
    const out: any = redactSensitive({
      email: 'a@b.c',
      password: 'hunter2',
      nested: { refresh_token: 'r', list: [{ pushToken: 'p', otp: '123456' }] },
    });
    expect(out.email).toBe('a@b.c');
    expect(out.password).toBe(REDACTED);
    expect(out.nested.refresh_token).toBe(REDACTED);
    expect(out.nested.list[0].pushToken).toBe(REDACTED);
    expect(out.nested.list[0].otp).toBe(REDACTED);
  });

  it('caps oversized bodies', () => {
    const out: any = redactAndCap({ blob: 'x'.repeat(50_000) }, 4096);
    expect(out.truncated).toBe(true);
    expect(JSON.stringify(out).length).toBeLessThan(1000);
  });

  it('refresh tokens are stored as SHA-256 hashes', () => {
    expect(hashToken('abc')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken('abc')).not.toContain('abc');
  });
});

describe('F-06 login lock-out and enumeration', () => {
  const role = { name: 'USER', permissions: [] };
  const makeAuth = (user: any) => {
    const prisma: any = {
      user: { findUnique: jest.fn().mockResolvedValue(user), update: jest.fn().mockResolvedValue({}) },
    };
    const service = new AuthService(
      prisma,
      {} as any,
      {} as any,
      { invalidate: jest.fn() } as any,
      new TokenRevocationService(),
    );
    return { prisma, service };
  };
  const hash = bcrypt.hashSync('right-password', 4);

  it('unknown e-mail, wrong password, inactive and locked all give the same 401', async () => {
    const cases = [
      null,
      { id: 'u', password: hash, isActive: true, failedAttempts: 0, updatedAt: new Date(), role },
      { id: 'u', password: hash, isActive: false, failedAttempts: 0, updatedAt: new Date(), role },
      { id: 'u', password: hash, isActive: true, failedAttempts: MAX_FAILED_LOGINS, updatedAt: new Date(), role },
    ];
    const messages = new Set<string>();
    for (const user of cases) {
      const { service } = makeAuth(user);
      const err = await service.validateUser('x@example.com', 'wrong').catch((e) => e);
      expect(err).toBeInstanceOf(UnauthorizedException);
      messages.add(err.message);
    }
    expect(messages.size).toBe(1);
  });

  it('a wrong password counts an attempt but never deactivates the account', async () => {
    const { service, prisma } = makeAuth({
      id: 'u', password: hash, isActive: true, failedAttempts: MAX_FAILED_LOGINS - 1, updatedAt: new Date(), role,
    });
    await expect(service.validateUser('x@example.com', 'wrong')).rejects.toBeInstanceOf(UnauthorizedException);
    const data = prisma.user.update.mock.calls[0][0].data;
    expect(data).toEqual({ failedAttempts: { increment: 1 } });
    expect(data).not.toHaveProperty('isActive');
  });

  it('the lock expires after the lock window', () => {
    const now = Date.now();
    expect(isLoginLocked({ failedAttempts: MAX_FAILED_LOGINS, updatedAt: new Date(now - 60_000) }, now)).toBe(true);
    expect(isLoginLocked({ failedAttempts: MAX_FAILED_LOGINS, updatedAt: new Date(now - 16 * 60_000) }, now)).toBe(false);
    expect(isLoginLocked({ failedAttempts: 1, updatedAt: new Date(now) }, now)).toBe(false);
  });

  it('a locked account cannot log in even with the right password', async () => {
    const { service } = makeAuth({
      id: 'u', password: hash, isActive: true, failedAttempts: MAX_FAILED_LOGINS, updatedAt: new Date(), role,
    });
    await expect(service.validateUser('x@example.com', 'right-password')).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('F-08 token revocation', () => {
  it('revokes a single token and all tokens of a user', () => {
    const svc = new TokenRevocationService();
    const now = Math.floor(Date.now() / 1000);
    svc.revoke('jti-1', now + 60);
    expect(svc.isRevoked({ jti: 'jti-1', sub: 'u', iat: now })).toBe(true);
    expect(svc.isRevoked({ jti: 'jti-2', sub: 'u', iat: now })).toBe(false);
    svc.revokeAllForUser('u');
    expect(svc.isRevoked({ jti: 'jti-3', sub: 'u', iat: now - 10 })).toBe(true);
    expect(svc.isRevoked({ jti: 'jti-4', sub: 'other', iat: now - 10 })).toBe(false);
  });
});

describe('F-10 crash reports', () => {
  it('ignores self-reported identity and bounds `extra`', async () => {
    const prisma: any = { appCrashLog: { create: jest.fn().mockResolvedValue({ id: 'c1' }) } };
    const service = new AppCrashLogsService(prisma);
    await service.create(
      { type: 'JS_ERROR', message: 'boom', userId: 'forged', userEmail: 'ceo@example.com', extra: { big: 'x'.repeat(10_000) } } as any,
      '1.2.3.4',
      null,
    );
    const data = prisma.appCrashLog.create.mock.calls[0][0].data;
    expect(data.userId).toBeNull();
    expect(data.userEmail).toBeNull();
    expect(data.extra).toMatchObject({ dropped: 'extra too large' });
  });

  it('takes identity from the token when present', async () => {
    const prisma: any = { appCrashLog: { create: jest.fn().mockResolvedValue({ id: 'c1' }) } };
    await new AppCrashLogsService(prisma).create(
      { type: 'JS_ERROR', message: 'boom', userEmail: 'forged@example.com' } as any,
      undefined,
      { id: 'real', email: 'real@example.com' },
    );
    expect(prisma.appCrashLog.create.mock.calls[0][0].data).toMatchObject({ userId: 'real', userEmail: 'real@example.com' });
  });

  it('strips newlines from logged text', () => {
    expect(sanitizeLogText('a\r\nFAKE LOG LINE')).not.toMatch(/[\r\n]/);
  });
});

describe('F-12 403 responses do not name roles or permissions', () => {
  const ctx = (user: any) =>
    ({
      getHandler: () => null,
      getClass: () => null,
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    }) as any;

  it('RolesGuard', () => {
    const reflector = { getAllAndOverride: () => ['ADMIN'] } as unknown as Reflector;
    const err = (() => { try { new RolesGuard(reflector).canActivate(ctx({ role: 'USER' })); } catch (e) { return e as Error; } })();
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err!.message).not.toMatch(/ADMIN|USER/);
  });

  it('PermissionsGuard', () => {
    const reflector = { getAllAndOverride: () => ['PROJECT_DELETE'] } as unknown as Reflector;
    const err = (() => { try { new PermissionsGuard(reflector).canActivate(ctx({ permissions: [] })); } catch (e) { return e as Error; } })();
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err!.message).not.toMatch(/PROJECT_DELETE/);
  });
});

describe('F-13 upload allow-list with signature check', () => {
  it('accepts a real PNG and PDF', () => {
    expect(detectAllowedType('a.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('image/png');
    expect(detectAllowedType('a.pdf', Buffer.from('%PDF-1.7\n'))).toBe('application/pdf');
  });

  it('rejects HTML, SVG and disguised files', () => {
    expect(detectAllowedType('a.html', Buffer.from('<html>'))).toBeNull();
    expect(detectAllowedType('a.svg', Buffer.from('<svg>'))).toBeNull();
    expect(detectAllowedType('a.png', Buffer.from('<script>alert(1)</script>'))).toBeNull();
  });
});

describe('F-14 financial fields are masked for ordinary users', () => {
  const run = async (role: string, data: any) =>
    (new SensitiveDataInterceptor() as any).maskSensitiveFields(data, role);

  it('masks budget and revenue for a USER, keeps them for ADMIN, never returns passwords', async () => {
    const project = { name: 'P', budgetCost: 100, revenue: 200, budgetHours: 10, user: { password: 'x', billingRatePerHour: 5 } };
    const forUser = await run('USER', project);
    expect(forUser).toMatchObject({ budgetCost: '***', revenue: '***', budgetHours: '***' });
    expect(forUser.user.billingRatePerHour).toBe('***');
    expect(forUser.user).not.toHaveProperty('password');
    const forAdmin = await run('ADMIN', project);
    expect(forAdmin.budgetCost).toBe(100);
    expect(forAdmin.user).not.toHaveProperty('password');
  });
});

describe('Authentication is the default (global JwtAuthGuard)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { JwtAuthGuard } = require('../auth/guards/jwt-auth.guard');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { HealthController } = require('../health.controller');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { ListsController } = require('../lists/lists.controller');

  const ctxFor = (cls: any, handler: string) =>
    ({
      getHandler: () => cls.prototype[handler],
      getClass: () => cls,
      switchToHttp: () => ({ getRequest: () => ({ headers: {} }), getResponse: () => ({}) }),
      getType: () => 'http',
      getArgs: () => [{ headers: {} }, {}],
    }) as any;

  it('lets the health check through without a token', () => {
    expect(new JwtAuthGuard(new Reflector()).canActivate(ctxFor(HealthController, 'health'))).toBe(true);
  });

  it('does not mark ordinary routes public', () => {
    const reflector = new Reflector();
    expect(reflector.getAllAndOverride('isPublic', [ListsController.prototype.remove, ListsController])).toBeUndefined();
  });
});
