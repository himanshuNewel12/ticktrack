/**
 * Regression tests for the rescan of build 2026-12-15 (findings R-01 … R-04). R-02 is
 * covered in security-findings.spec.ts with the other lock-out tests.
 */
import 'reflect-metadata';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret-1234';
process.env.REFRESH_TOKEN_SECRET = process.env.REFRESH_TOKEN_SECRET || 'refresh-secret-refresh-secret-refresh-1';

import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ActivityStatus } from '@prisma/client';

import { createPreParseRateLimit } from '../common/pre-parse-rate-limit';
import { rateLimitIdentity } from '../common/rate-limit-identity';
import { resetThrottleLog, throttleLogSnapshot } from '../common/throttle-log';
import { AuthService, hashToken } from '../auth/auth.service';
import { JWT_ISSUER } from '../auth/auth.config';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { SessionService } from '../auth/session.service';
import { TokenRevocationService } from '../auth/token-revocation.service';
import { LoginAttemptService } from '../auth/lockout';
import { passwordFingerprint } from '../auth/password-fingerprint';
import { ActivitiesService } from '../activities/activities.service';

const jwt = new JwtService({ secret: process.env.JWT_SECRET, signOptions: { algorithm: 'HS256' } });
const tokenFor = (sub: string, extra: object = {}) => jwt.sign({ sub, ...extra });

function request(opts: { ip?: string; path?: string; token?: string; body?: boolean }) {
  return {
    ip: opts.ip ?? '203.0.113.10',
    path: opts.path ?? '/api/v1/activities',
    headers: {
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.body ? { 'content-length': '12' } : {}),
    },
  } as any;
}

function run(limiter: ReturnType<typeof createPreParseRateLimit>, req: any): number {
  let status = 200;
  const res: any = {
    setHeader: jest.fn(),
    status: (code: number) => {
      status = code;
      return res;
    },
    json: () => res,
  };
  limiter(req, res, () => undefined);
  return status;
}

describe('R-01 request limits are per user for signed-in traffic', () => {
  beforeEach(() => resetThrottleLog());

  it('one busy user on a shared address does not block colleagues on the same address', () => {
    const limiter = createPreParseRateLimit(5, 3);
    const alice = tokenFor('alice');
    const bob = tokenFor('bob');
    const statuses = Array.from({ length: 4 }, () => run(limiter, request({ token: alice })));
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(run(limiter, request({ token: bob }))).toBe(200);
    // anonymous traffic (e.g. a login) from the same address has its own allowance
    expect(run(limiter, request({ path: '/api/v1/auth/login' }))).toBe(200);
  });

  it('anonymous and invalid-token requests are counted per address', () => {
    const limiter = createPreParseRateLimit(2, 100);
    expect(run(limiter, request({}))).toBe(200);
    expect(run(limiter, request({ token: 'not-a-token' }))).toBe(200);
    expect(run(limiter, request({ token: jwt.sign({ sub: 'x' }, { secret: 'wrong-secret-wrong-secret-wrong-1234' }) }))).toBe(429);
    expect(run(limiter, request({ ip: '198.51.100.7' }))).toBe(200);
  });

  it('a refresh token in the header does not earn a per-user allowance', () => {
    expect(rateLimitIdentity(request({ token: tokenFor('u', { typ: 'refresh' }) }))).toBe('ip:203.0.113.10');
    expect(rateLimitIdentity(request({ token: tokenFor('u') }))).toBe('user:u');
  });

  it('the health check refuses bodies and has its own small limit', () => {
    const limiter = createPreParseRateLimit(1000, 1000);
    expect(run(limiter, request({ path: '/api/v1/health', body: true }))).toBe(400);
    const statuses = Array.from({ length: 61 }, () => run(limiter, request({ path: '/api/v1/health' })));
    expect(statuses.filter((s) => s === 429)).toHaveLength(1);
  });

  it('rejections are logged in aggregate', () => {
    const limiter = createPreParseRateLimit(1, 1);
    for (let i = 0; i < 20; i++) run(limiter, request({}));
    expect(throttleLogSnapshot()).toEqual({ rejected: 19, clients: 1 });
  });
});

describe('R-03 database-backed sessions', () => {
  const user = { id: 'u', email: 'e', isActive: true, passwordFingerprint: passwordFingerprint('H'), role: 'USER', permissions: [] };
  const bearer: any = { headers: { authorization: 'Bearer x' }, method: 'GET' };
  const ours = { sub: 'u', iss: JWT_ISSUER, sid: 's1', pwv: passwordFingerprint('H') };
  const strategy = (sessionActive = true) =>
    new JwtStrategy(
      { get: jest.fn().mockResolvedValue(user) } as any,
      new TokenRevocationService(),
      { isActive: jest.fn().mockResolvedValue(sessionActive) } as any,
    );

  afterEach(() => {
    delete process.env.ACCEPT_BACKEND_TOKENS;
  });

  it('accepts a token only while its session row exists', async () => {
    await expect(strategy(true).validate(bearer, ours)).resolves.toMatchObject({ userId: 'u', sid: 's1' });
    await expect(strategy(false).validate(bearer, ours)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses backend tokens (no session, no password fingerprint) unless explicitly allowed', async () => {
    const backendToken = { sub: 'u', role: 'USER' };
    await expect(strategy().validate(bearer, backendToken)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(strategy().validate(bearer, { ...ours, sid: undefined })).rejects.toBeInstanceOf(UnauthorizedException);
    process.env.ACCEPT_BACKEND_TOKENS = 'true';
    await expect(strategy().validate(bearer, backendToken)).resolves.toMatchObject({ userId: 'u' });
    await expect(strategy().validate(bearer, { ...backendToken, iss: 'someone-else' })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('session lookups hit the database, are cached briefly and can be invalidated', async () => {
    const future = new Date(Date.now() + 3600_000);
    const prisma: any = { refreshToken: { findUnique: jest.fn().mockResolvedValue({ userId: 'u', expiresAt: future }) } };
    const sessions = new SessionService(prisma);
    await expect(sessions.isActive('s1', 'u')).resolves.toBe(true);
    await expect(sessions.isActive('s1', 'u')).resolves.toBe(true);
    expect(prisma.refreshToken.findUnique).toHaveBeenCalledTimes(1);
    await expect(sessions.isActive('s1', 'someone-else')).resolves.toBe(false);

    prisma.refreshToken.findUnique.mockResolvedValue(null); // logged out on another instance
    await expect(sessions.isActive('s1', 'u', Date.now() + 16_000)).resolves.toBe(false);

    prisma.refreshToken.findUnique.mockResolvedValue({ userId: 'u', expiresAt: future });
    sessions.invalidate('s1');
    await expect(sessions.isActive('s1', 'u')).resolves.toBe(true);
    prisma.refreshToken.findUnique.mockResolvedValue({ userId: 'u', expiresAt: new Date(Date.now() - 1) });
    sessions.invalidateUser('u');
    await expect(sessions.isActive('s1', 'u')).resolves.toBe(false);
  });

  const makeAuth = (prisma: any) => {
    const sessions = { invalidate: jest.fn(), invalidateUser: jest.fn() };
    const service = new AuthService(
      prisma,
      new JwtService({ secret: process.env.JWT_SECRET }),
      {} as any,
      { invalidate: jest.fn() } as any,
      new TokenRevocationService(),
      new LoginAttemptService(),
      sessions as any,
    );
    return { service, sessions };
  };

  it('logout deletes the session row, so the access token dies everywhere', async () => {
    const prisma: any = { refreshToken: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) } };
    const { service, sessions } = makeAuth(prisma);
    await service.logout({ userId: 'u', jti: 'j', exp: 0, sid: 's1' }, undefined, false, {} as any);
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u', OR: [{ id: 's1' }] } });
    expect(sessions.invalidate).toHaveBeenCalledWith('s1');
  });

  it('refresh rotates the token inside the same session, once', async () => {
    const role = { name: 'USER', permissions: [] };
    const prisma: any = {
      refreshToken: {
        findFirst: jest.fn().mockImplementation(async ({ where }: any) => ({
          id: 's1',
          token: where.token,
          expiresAt: new Date(Date.now() + 60_000),
          createdAt: new Date(),
        })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      user: { findUnique: jest.fn().mockResolvedValue({ id: 'u', email: 'e', isActive: true, password: 'H', role }) },
    };
    const { service } = makeAuth(prisma);
    const presented = new JwtService().sign(
      { sub: 'u', typ: 'refresh', pwv: passwordFingerprint('H') },
      { secret: process.env.REFRESH_TOKEN_SECRET, algorithm: 'HS256' },
    );
    const result = await service.refresh(presented, {} as any);
    expect(prisma.refreshToken.updateMany.mock.calls[0][0].where).toEqual({ id: 's1', userId: 'u', token: hashToken(presented) });
    expect((jwt.decode(result.access_token) as any).sid).toBe('s1');

    prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 }); // a parallel refresh won the race
    await expect(service.refresh(presented, {} as any)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('R-04 assignees cannot take over or cancel an activity', () => {
  const base = {
    id: 'a1',
    createdById: 'creator',
    assignedById: 'manager',
    status: ActivityStatus.PENDING,
    startAt: new Date('2026-12-20T09:00:00Z'),
    endAt: new Date('2026-12-20T10:00:00Z'),
    allDay: false,
    assignees: [{ user: { id: 'assignee' } }],
    watchers: [],
    escalators: [],
  };
  const service = (activity: any) =>
    new ActivitiesService(
      { activity: { findUnique: jest.fn().mockResolvedValue(activity) } } as any,
      {} as any,
      {} as any,
      {} as any,
    );
  const as = (id: string) => ({ id, role: 'USER' });

  it('an assignee cannot edit the activity', async () => {
    await expect(service(base).update('a1', { name: 'mine now' } as any, as('assignee'))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('only the creator or an admin can change who is on it', async () => {
    for (const dto of [{ assigneeIds: ['x'] }, { watcherIds: [] }, { escalatorIds: [] }, { assignedById: 'assignee' }]) {
      await expect(service(base).update('a1', dto as any, as('manager'))).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it('an assignee cannot cancel through the status route or reopen a cancelled activity', async () => {
    await expect(service(base).updateStatus('a1', { status: ActivityStatus.CANCELLED } as any, as('assignee')))
      .rejects.toBeInstanceOf(ForbiddenException);
    await expect(service({ ...base, status: ActivityStatus.CANCELLED }).updateStatus('a1', { status: ActivityStatus.PENDING } as any, as('assignee')))
      .rejects.toBeInstanceOf(ForbiddenException);
    await expect(service(base).cancel('a1', {} as any, as('assignee'))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('an assignee can still complete it (passes the permission check)', async () => {
    const svc = service(base);
    const err = await svc.updateStatus('a1', { status: ActivityStatus.COMPLETED } as any, as('assignee')).catch((e) => e);
    expect(err).not.toBeInstanceOf(ForbiddenException); // fails later on the stub prisma, not on permissions
  });
});
