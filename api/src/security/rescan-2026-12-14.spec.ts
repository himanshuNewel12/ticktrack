/**
 * Regression tests for the rescan of build 2026-12-14 (findings N-01 … N-09). N-01 is
 * covered in security-findings.spec.ts with the other lock-out tests.
 */
import 'reflect-metadata';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret-1234';

import { BadRequestException, Body, Controller, NotFoundException, Post, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { AllExceptionsFilter } from '../common/filters/http-exception.filter';
import { createPreParseRateLimit } from '../common/pre-parse-rate-limit';
import { bodyParserErrorHandler } from '../common/body-parser-errors';
import { AuthService, hashToken } from '../auth/auth.service';
import { passwordFingerprint } from '../auth/password-fingerprint';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { TokenRevocationService } from '../auth/token-revocation.service';
import { LoginAttemptService } from '../auth/lockout';
import { assertAuthSecrets, JWT_ISSUER } from '../auth/auth.config';
import { TasksService } from '../tasks/tasks.service';
import { ScopeResolverService } from '../common/scope-resolver.service';
import { ActivityVoiceService } from '../activities/activity-voice.service';
import { resetUploadQuota } from '../common/upload-quota';
import { UsersService } from '../users/users.service';

@Controller('echo')
class EchoController {
  @Post()
  echo(@Body() body: unknown) {
    return { ok: true, body };
  }
}

describe('N-02 malformed and oversized bodies', () => {
  let app: NestExpressApplication;
  let base: string;
  const errorLog = { create: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [EchoController] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false, logger: false });
    app.use(createPreParseRateLimit(20));
    app.useBodyParser('json', { limit: '256kb' });
    app.use(bodyParserErrorHandler);
    app.useGlobalFilters(new AllExceptionsFilter({ errorLog } as any));
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/echo`.replace('[::1]', '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => errorLog.create.mockClear());

  const post = (body: string) =>
    fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });

  it('broken JSON returns 400 and is not stored', async () => {
    const res = await post('{"broken":');
    expect(res.status).toBe(400);
    expect(errorLog.create).not.toHaveBeenCalled();
  });

  it('a body over the limit returns 413 (not 500) and is not stored', async () => {
    const res = await post(JSON.stringify({ blob: 'x'.repeat(300 * 1024) }));
    expect(res.status).toBe(413);
    const json: any = await res.json();
    expect(json.message).toBe('Request body too large');
    expect(errorLog.create).not.toHaveBeenCalled();
  });

  it('malformed requests are rate-limited before parsing', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) statuses.push((await post('{bad')).status);
    expect(statuses).toContain(429);
    expect(errorLog.create).not.toHaveBeenCalled();
  });
});

describe('N-03 / N-06 refresh and access tokens', () => {
  const role = { name: 'USER', permissions: [] };

  const sessions = () => ({ isActive: jest.fn().mockResolvedValue(true), invalidate: jest.fn(), invalidateUser: jest.fn() }) as any;
  const auth = (prisma: any, jwt: any) =>
    new AuthService(prisma, jwt, {} as any, { invalidate: jest.fn() } as any, new TokenRevocationService(), new LoginAttemptService(), sessions());

  it('only the hashed refresh token is looked up (plain-text rows no longer work)', async () => {
    const prisma: any = { refreshToken: { findFirst: jest.fn().mockResolvedValue(null) } };
    const jwt: any = { verify: jest.fn().mockReturnValue({ sub: 'u', typ: 'refresh' }) };
    await expect(auth(prisma, jwt).refresh('raw-token', {} as any)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.refreshToken.findFirst.mock.calls[0][0].where.token).toBe(hashToken('raw-token'));
  });

  it('an access token cannot be used as a refresh token', async () => {
    const prisma: any = { refreshToken: { findFirst: jest.fn() } };
    const jwt: any = { verify: jest.fn().mockReturnValue({ sub: 'u' }) };
    await expect(auth(prisma, jwt).refresh('t', {} as any)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.refreshToken.findFirst).not.toHaveBeenCalled();
  });

  it('a refresh issued before a password change is refused and ends the session', async () => {
    const prisma: any = {
      refreshToken: { findFirst: jest.fn().mockImplementation(async ({ where }: any) => ({ id: 's1', token: where.token, expiresAt: new Date(Date.now() + 60_000), createdAt: new Date() })), deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
      user: { findUnique: jest.fn().mockResolvedValue({ id: 'u', email: 'e', isActive: true, password: 'NEW-HASH', role }) },
    };
    const jwt: any = { verify: jest.fn().mockReturnValue({ sub: 'u', typ: 'refresh', pwv: passwordFingerprint('OLD-HASH') }) };
    await expect(auth(prisma, jwt).refresh('t', {} as any)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { id: 's1' } });
  });

  const strategy = (record: any) =>
    new JwtStrategy({ get: jest.fn().mockResolvedValue(record) } as any, new TokenRevocationService(), sessions());
  const bearer: any = { headers: { authorization: 'Bearer x' }, method: 'GET' };
  const user = { id: 'u', email: 'e', isActive: true, passwordFingerprint: passwordFingerprint('H'), role: 'USER', permissions: [] };
  const ours = { iss: JWT_ISSUER, sid: 's1' };

  it('a refresh token is rejected as an access token', async () => {
    await expect(strategy(user).validate(bearer, { ...ours, sub: 'u', pwv: passwordFingerprint('H'), typ: 'refresh' })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('access tokens issued before a password change are rejected', async () => {
    await expect(strategy(user).validate(bearer, { ...ours, sub: 'u', pwv: passwordFingerprint('OLD') })).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(strategy(user).validate(bearer, { ...ours, sub: 'u', pwv: passwordFingerprint('H') })).resolves.toMatchObject({ userId: 'u', sid: 's1' });
  });

  describe('signing secrets', () => {
    const saved = { ...process.env };
    afterEach(() => {
      process.env = { ...saved };
    });

    it('refuses to start in production with short or identical secrets', () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'short';
      process.env.REFRESH_TOKEN_SECRET = 'x'.repeat(40);
      expect(() => assertAuthSecrets()).toThrow(/Refusing to start/);
      process.env.JWT_SECRET = 'y'.repeat(40);
      process.env.REFRESH_TOKEN_SECRET = 'y'.repeat(40);
      expect(() => assertAuthSecrets()).toThrow(/identical/);
      process.env.REFRESH_TOKEN_SECRET = 'z'.repeat(40);
      expect(() => assertAuthSecrets()).not.toThrow();
    });

    it('only warns outside production', () => {
      process.env.NODE_ENV = 'development';
      process.env.JWT_SECRET = 'short';
      process.env.REFRESH_TOKEN_SECRET = 'short2';
      expect(() => assertAuthSecrets({ warn: jest.fn() } as any)).not.toThrow();
    });
  });
});

describe('N-04 task references must belong to the task project', () => {
  const oldTask = {
    id: 't1', projectId: 'P1', parentId: null, subTasks: [], taskAssignees: [], assigneeId: null,
    milestoneId: null, crId: null, sprintId: null, predecessorId: null,
  };
  const build = (foreign: string) => {
    const prisma: any = {
      task: {
        findUnique: jest.fn().mockImplementation(({ where }: any) =>
          where.id === 't1'
            ? Promise.resolve({ ...oldTask, createdById: 'me', project: { pmId: 'pm' } })
            : Promise.resolve({ projectId: foreign === 'predecessorId' ? 'P2' : 'P1' })),
      },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) },
      milestone: { findUnique: jest.fn().mockResolvedValue({ projectId: foreign === 'milestoneId' ? 'P2' : 'P1' }) },
      changeRequest: { findUnique: jest.fn().mockResolvedValue({ projectId: foreign === 'crId' ? 'P2' : 'P1' }) },
      sprint: { findUnique: jest.fn().mockResolvedValue({ projectId: foreign === 'sprintId' ? 'P2' : 'P1' }) },
    };
    return new TasksService(prisma, {} as any, {} as any);
  };

  it.each(['milestoneId', 'crId', 'sprintId', 'predecessorId'])('rejects a %s from another project', async (field) => {
    await expect(build(field).update('t1', { [field]: 'foreign-id' } as any, { id: 'me', role: 'USER' }))
      .rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('N-05 department scope with no department', () => {
  it('returns only the caller', async () => {
    const prisma: any = {
      user: { findUnique: jest.fn().mockResolvedValue({ departmentId: null }), findMany: jest.fn() },
    };
    await expect(new ScopeResolverService(prisma).resolveAllowedUserIds('me', 'DEPARTMENT' as any)).resolves.toEqual(['me']);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });
});

describe('N-07 voice notes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-'));
  const config: any = { get: () => dir };
  const m4a = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypM4A '), Buffer.alloc(32)]);
  const file = (size = m4a.length): any => ({ originalname: 'note.m4a', mimetype: 'audio/mp4', buffer: m4a, size });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  beforeEach(() => resetUploadQuota());

  it('counts towards the daily upload quota', async () => {
    process.env.FILE_UPLOAD_DAILY_MB = '0.00006'; // ~62 bytes: one 44-byte note fits, two do not
    const voice = new ActivityVoiceService(config, {} as any);
    await voice.save(file(), 'u1');
    await expect(voice.save(file(), 'u1')).rejects.toThrow(/Daily upload limit/);
    delete process.env.FILE_UPLOAD_DAILY_MB;
  });

  it('streaming needs the uploader or an activity the caller can see', async () => {
    const prisma: any = { activity: { findFirst: jest.fn().mockResolvedValue(null) } };
    const voice = new ActivityVoiceService(config, prisma);
    const { file: name } = await voice.save(file(), 'owner');
    await expect(voice.assertCanStream(name, { userId: 'owner', role: 'USER' })).resolves.toBeUndefined();
    await expect(voice.assertCanStream(name, { userId: 'stranger', role: 'USER' })).rejects.toBeInstanceOf(NotFoundException);
    prisma.activity.findFirst.mockResolvedValue({ id: 'a1' });
    await expect(voice.assertCanStream(name, { userId: 'watcher', role: 'USER' })).resolves.toBeUndefined();
  });

  it('removes old voice notes that no activity uses, and keeps used ones', async () => {
    const used = '11111111-1111-4111-8111-111111111111.m4a';
    const orphan = '22222222-2222-4222-8222-222222222222.m4a';
    const prisma: any = {
      activity: { findMany: jest.fn().mockResolvedValue([{ descriptionAudioFile: used }]) },
      activityAction: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const voice = new ActivityVoiceService(config, prisma);
    const voiceDir: string = (voice as any).dir;
    for (const n of [used, orphan]) {
      fs.writeFileSync(path.join(voiceDir, n), m4a);
      const old = new Date(Date.now() - 72 * 3600 * 1000);
      fs.utimesSync(path.join(voiceDir, n), old, old);
    }
    await voice.removeOrphans();
    expect(fs.existsSync(path.join(voiceDir, used))).toBe(true);
    expect(fs.existsSync(path.join(voiceDir, orphan))).toBe(false);
  });
});

describe('N-08 staff list role names', () => {
  it('returns role only to ADMIN and HR', async () => {
    const prisma: any = { user: { findMany: jest.fn().mockResolvedValue([]) } };
    const users = new UsersService(prisma, {} as any, {} as any);
    await users.findAssignableUsers('USER');
    expect(prisma.user.findMany.mock.calls[0][0].select).not.toHaveProperty('role');
    await users.findAssignableUsers('ADMIN');
    expect(prisma.user.findMany.mock.calls[1][0].select).toHaveProperty('role');
  });
});
