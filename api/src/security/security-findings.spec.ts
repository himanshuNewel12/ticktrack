/**
 * Regression tests for the TickTrack security findings (assessment of 10 December 2026).
 * Each block names the finding it guards. Prisma is mocked: these tests check the
 * authorisation decisions, not the database.
 */
import 'reflect-metadata';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret-1234';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as bcrypt from 'bcrypt';

import { ListsService } from '../lists/lists.service';
import { TasksService } from '../tasks/tasks.service';
import { TimesheetsService } from '../timesheets/timesheets.service';
import { AuthService, hashToken } from '../auth/auth.service';
import { LoginAttemptService, lockWindowMs, MAX_FAILED_LOGINS, MAX_FAILURES_PER_ACCOUNT } from '../auth/lockout';
import { JWT_ISSUER } from '../auth/auth.config';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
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

describe('F-06 / N-01 login lock-out and enumeration', () => {
  const role = { name: 'USER', permissions: [] };
  const hash = bcrypt.hashSync('right-password', 4);
  const activeUser = { id: 'u', email: 'x@example.com', password: hash, isActive: true, failedAttempts: 0, role };

  const makeAuth = (user: any, attempts = new LoginAttemptService()) => {
    const prisma: any = {
      user: { findUnique: jest.fn().mockResolvedValue(user), update: jest.fn().mockResolvedValue({}) },
    };
    const service = new AuthService(
      prisma,
      {} as any,
      {} as any,
      { invalidate: jest.fn() } as any,
      new TokenRevocationService(),
      attempts,
      { invalidate: jest.fn(), invalidateUser: jest.fn() } as any,
    );
    return { prisma, service, attempts };
  };

  it('unknown e-mail, wrong password, inactive and locked all give the same 401', async () => {
    const locked = new LoginAttemptService();
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) locked.recordFailure('x@example.com', '1.1.1.1');
    const cases: [any, LoginAttemptService][] = [
      [null, new LoginAttemptService()],
      [activeUser, new LoginAttemptService()],
      [{ ...activeUser, isActive: false }, new LoginAttemptService()],
      [activeUser, locked],
    ];
    const messages = new Set<string>();
    for (const [user, attempts] of cases) {
      const { service } = makeAuth(user, attempts);
      const err = await service.validateUser('x@example.com', 'wrong', '1.1.1.1').catch((e) => e);
      expect(err).toBeInstanceOf(UnauthorizedException);
      messages.add(err.message);
    }
    expect(messages.size).toBe(1);
  });

  it('never writes failure counts to the shared failedAttempts column or deactivates', async () => {
    const { service, prisma } = makeAuth(activeUser);
    for (let i = 0; i < MAX_FAILED_LOGINS + 2; i++) {
      await service.validateUser('x@example.com', 'wrong', '1.1.1.1').catch(() => undefined);
    }
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('locks the account for the attacking address only, not for the owner elsewhere', async () => {
    const { service } = makeAuth(activeUser);
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) {
      await service.validateUser('x@example.com', 'wrong', '6.6.6.6').catch(() => undefined);
    }
    await expect(service.validateUser('x@example.com', 'right-password', '6.6.6.6')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(service.validateUser('x@example.com', 'right-password', '10.0.0.5')).resolves.toMatchObject({ id: 'u' });
  });

  it('starts counting from zero when the lock ends', () => {
    const attempts = new LoginAttemptService();
    const t0 = Date.now();
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) attempts.recordFailure('a', 'ip', t0);
    expect(attempts.isLocked('a', 'ip', t0 + 1000)).toBe(true);
    const after = t0 + lockWindowMs() + 1000;
    expect(attempts.isLocked('a', 'ip', after)).toBe(false);
    attempts.recordFailure('a', 'ip', after); // one more wrong password after the lock
    expect(attempts.isLocked('a', 'ip', after + 1000)).toBe(false);
  });

  it('failures from many addresses slow the account down but never lock it (R-02)', async () => {
    const attempts = new LoginAttemptService();
    const slept: number[] = [];
    (attempts as any).sleep = (ms: number) => {
      slept.push(ms);
      return Promise.resolve();
    };
    const { service } = makeAuth(activeUser, attempts);
    for (let i = 0; i < MAX_FAILURES_PER_ACCOUNT; i++) attempts.recordFailure('x@example.com', `10.0.${i}.1`);
    expect(attempts.isLocked('x@example.com', '192.168.1.1')).toBe(false);
    expect(attempts.accountDelayMs('x@example.com')).toBe(5000);
    await expect(service.validateUser('x@example.com', 'right-password', '192.168.1.1')).resolves.toMatchObject({ id: 'u' });
    expect(slept).toEqual([5000]);
  });

  it('the lock never rejects an existing session (JwtStrategy does not check it)', async () => {
    const strategy = new JwtStrategy(
      { get: jest.fn().mockResolvedValue({ id: 'u', email: 'e', isActive: true, passwordFingerprint: 'fp', role: 'USER', permissions: [] }) } as any,
      new TokenRevocationService(),
      { isActive: jest.fn().mockResolvedValue(true) } as any,
    );
    const req: any = { headers: { authorization: 'Bearer x' }, method: 'GET' };
    await expect(strategy.validate(req, { sub: 'u', pwv: 'fp', sid: 's', iss: JWT_ISSUER })).resolves.toMatchObject({ userId: 'u' });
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
