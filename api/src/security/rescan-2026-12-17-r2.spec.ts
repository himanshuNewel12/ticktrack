/**
 * Regression tests for the rescan of build 2026-12-17-r2 (findings U-01 to U-03). Token
 * signing goes through a signer configured like AuthModule (session-table.fixture.ts).
 */
import 'reflect-metadata';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret-1234';
process.env.REFRESH_TOKEN_SECRET = process.env.REFRESH_TOKEN_SECRET || 'refresh-secret-refresh-secret-refresh-1';

import { UnauthorizedException } from '@nestjs/common';

import { hashToken } from '../auth/auth.service';
import { assertSessionSettings, refreshTokenTtlMs } from '../auth/auth.config';
import { SessionService } from '../auth/session.service';
import { ageRotation, DAY, decode, makeAuth, sessionTable, signIn } from './session-table.fixture';

afterEach(() => {
  delete process.env.SESSION_MAX_AGE_DAYS;
  delete process.env.SESSION_MAX_PER_USER;
  delete process.env.REFRESH_TOKEN_EXPIRES_IN;
});

describe('U-01 refresh in the last days of a session', () => {
  it.each([20, 25, 29.9])('a session %s days old refreshes, and the token ends with the session', async (age) => {
    const { rows, prisma } = sessionTable();
    const { service } = makeAuth(prisma);
    const login = await signIn(service);
    const sid = decode(login.refresh_token).sid;
    const createdAt = new Date(Date.now() - age * DAY);
    rows.get(sid).createdAt = createdAt;

    const next = await service.refresh(login.refresh_token, {} as any);
    const exp = decode(next.refresh_token).exp * 1000;
    expect(exp).toBeLessThanOrEqual(createdAt.getTime() + 30 * DAY);
    expect(exp).toBeLessThanOrEqual(Date.now() + 7 * DAY + 1000);
    expect(decode(next.access_token).sid).toBe(sid);
  });

  it('a session past its maximum age gets a refusal (401), not a server error', async () => {
    const { rows, prisma } = sessionTable();
    const { service } = makeAuth(prisma);
    const login = await signIn(service);
    rows.get(decode(login.refresh_token).sid).createdAt = new Date(Date.now() - 31 * DAY);
    await expect(service.refresh(login.refresh_token, {} as any)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('start-up is refused when sessions are shorter than one refresh token', () => {
    process.env.REFRESH_TOKEN_EXPIRES_IN = '7d';
    process.env.SESSION_MAX_AGE_DAYS = '3';
    expect(() => assertSessionSettings()).toThrow(/SESSION_MAX_AGE_DAYS/);
    process.env.SESSION_MAX_AGE_DAYS = '30';
    expect(() => assertSessionSettings()).not.toThrow();
    expect(refreshTokenTtlMs()).toBe(7 * DAY);
  });

  it('an access token stops at the session end, even if the row has not expired', async () => {
    const prisma: any = {
      refreshToken: {
        findUnique: jest.fn().mockResolvedValue({
          userId: 'u',
          expiresAt: new Date(Date.now() + DAY),
          createdAt: new Date(Date.now() - 31 * DAY),
        }),
      },
    };
    await expect(new SessionService(prisma).isActive('s1', 'u')).resolves.toBe(false);
  });
});

describe('U-02 repeated and parallel refreshes keep the session', () => {
  it('two simultaneous refreshes with the same token both succeed with the same tokens', async () => {
    const { rows, prisma } = sessionTable();
    const { service } = makeAuth(prisma);
    const login = await signIn(service);
    const sid = decode(login.refresh_token).sid;

    const [a, b] = await Promise.all([
      service.refresh(login.refresh_token, {} as any),
      service.refresh(login.refresh_token, {} as any),
    ]);
    expect(a).toEqual(b);
    expect(rows.has(sid)).toBe(true);
    await expect(service.refresh(a.refresh_token, {} as any)).resolves.toBeDefined();
  });

  it('a retry after a lost response gets the same answer again', async () => {
    const { rows, prisma } = sessionTable();
    const { service } = makeAuth(prisma);
    const login = await signIn(service);

    const first = await service.refresh(login.refresh_token, {} as any);
    const retry = await service.refresh(login.refresh_token, {} as any);
    expect(retry).toEqual(first);
    expect(rows.has(decode(login.refresh_token).sid)).toBe(true);
  });

  it('on another instance a quick repeat is refused but the session is kept', async () => {
    const { rows, prisma } = sessionTable();
    const { service } = makeAuth(prisma);
    const { service: otherInstance } = makeAuth(prisma);
    const login = await signIn(service);
    const sid = decode(login.refresh_token).sid;

    const first = await service.refresh(login.refresh_token, {} as any);
    await expect(otherInstance.refresh(login.refresh_token, {} as any)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(rows.has(sid)).toBe(true);
    await expect(service.refresh(first.refresh_token, {} as any)).resolves.toBeDefined();
  });

  it('an old token presented after the grace period still ends the session', async () => {
    const { rows, prisma } = sessionTable();
    const { service } = makeAuth(prisma);
    jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
    const login = await signIn(service);
    const sid = decode(login.refresh_token).sid;

    await service.refresh(login.refresh_token, {} as any);
    ageRotation(rows, sid, 31_000);
    (service as any).recentRotations.clear();
    await expect(service.refresh(login.refresh_token, {} as any)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(rows.has(sid)).toBe(false);
  });
});

describe('U-03 clean-up only touches sessions this service wrote', () => {
  it("backend rows (unhashed tokens) are neither deleted nor counted towards the cap", async () => {
    process.env.SESSION_MAX_PER_USER = '10';
    const { rows, prisma } = sessionTable();
    const now = Date.now();
    // 10 live and 3 expired rows written the way backend writes them (the JWT itself).
    for (let i = 0; i < 13; i++) {
      rows.set(`web-${i}`, {
        id: `web-${i}`,
        userId: 'u',
        token: `eyJhbGciOiJIUzI1NiJ9.web-${i}.signature`,
        createdAt: new Date(now - (20 - i) * 60_000),
        expiresAt: new Date(i < 3 ? now - DAY : now + DAY),
      });
    }
    const { service } = makeAuth(prisma);
    await signIn(service);

    for (let i = 0; i < 13; i++) expect(rows.has(`web-${i}`)).toBe(true);
    expect([...rows.values()].filter((r) => r.token === hashToken('x') || /^[0-9a-f]{64}$/.test(r.token))).toHaveLength(1);
  });

  it("this service's expired and surplus rows are still removed", async () => {
    process.env.SESSION_MAX_PER_USER = '2';
    const { rows, prisma } = sessionTable();
    rows.set('mine-expired', { id: 'mine-expired', userId: 'u', token: hashToken('a'), createdAt: new Date(Date.now() - 2 * DAY), expiresAt: new Date(Date.now() - DAY) });
    rows.set('mine-old', { id: 'mine-old', userId: 'u', token: hashToken('b'), createdAt: new Date(Date.now() - DAY), expiresAt: new Date(Date.now() + DAY) });
    rows.set('mine-aged-out', { id: 'mine-aged-out', userId: 'u', token: hashToken('c'), createdAt: new Date(Date.now() - 31 * DAY), expiresAt: new Date(Date.now() + DAY) });
    const { service } = makeAuth(prisma);
    await signIn(service);
    await signIn(service);

    expect(rows.has('mine-expired')).toBe(false);
    expect(rows.has('mine-aged-out')).toBe(false);
    expect(rows.has('mine-old')).toBe(false); // the oldest beyond the cap of 2
    expect([...rows.values()].filter((r) => r.userId === 'u')).toHaveLength(2);
  });
});
