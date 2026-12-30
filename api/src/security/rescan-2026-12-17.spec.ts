/**
 * Regression tests for the rescan of build 2026-12-17 (findings T-01 and T-02).
 */
import 'reflect-metadata';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret-1234';
process.env.REFRESH_TOKEN_SECRET = process.env.REFRESH_TOKEN_SECRET || 'refresh-secret-refresh-secret-refresh-1';

import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

import { throttlerIdentity } from '../common/rate-limit-identity';
import { hashToken } from '../auth/auth.service';
import { passwordFingerprint } from '../auth/password-fingerprint';
import { ageRotation, DAY, decode, makeAuth, sessionTable, signIn } from './session-table.fixture';

const signRefresh = (payload: object, secret = process.env.REFRESH_TOKEN_SECRET) =>
  new JwtService().sign({ typ: 'refresh', ...payload }, { secret, algorithm: 'HS256' });

describe('T-01 token refresh is counted per session', () => {
  const refreshRequest = (body: any, ip = '203.0.113.10') =>
    ({ ip, originalUrl: '/api/v1/auth/refresh', headers: {}, body }) as any;

  it('a valid refresh token is counted against its session, not the address', () => {
    const a = throttlerIdentity(refreshRequest({ refresh_token: signRefresh({ sub: 'u1', sid: 's1' }) }));
    const b = throttlerIdentity(refreshRequest({ refresh_token: signRefresh({ sub: 'u2', sid: 's2' }) }));
    expect(a).toBe('session:s1');
    expect(b).toBe('session:s2');
  });

  it('invalid, forged and access tokens on refresh are counted per address', () => {
    expect(throttlerIdentity(refreshRequest({ refresh_token: 'garbage' }))).toBe('ip:203.0.113.10');
    const forged = signRefresh({ sub: 'u1', sid: 's1' }, 'not-the-refresh-secret-not-the-refresh-secret');
    expect(throttlerIdentity(refreshRequest({ refresh_token: forged }))).toBe('ip:203.0.113.10');
    const access = new JwtService().sign({ sub: 'u1', sid: 's1' }, { secret: process.env.REFRESH_TOKEN_SECRET });
    expect(throttlerIdentity(refreshRequest({ refresh_token: access }))).toBe('ip:203.0.113.10');
  });

  it('login stays per address, even with a refresh token in the body', () => {
    const req = refreshRequest({ refresh_token: signRefresh({ sub: 'u1', sid: 's1' }) });
    req.originalUrl = '/api/v1/auth/login';
    expect(throttlerIdentity(req)).toBe('ip:203.0.113.10');
  });
});

describe('T-02 refresh-token reuse, session age and session cap', () => {
  afterEach(() => {
    delete process.env.SESSION_MAX_AGE_DAYS;
    delete process.env.SESSION_MAX_PER_USER;
  });

  it('refresh tokens carry the session id and the session keeps it', async () => {
    const { prisma } = sessionTable();
    const { service } = makeAuth(prisma);
    const login = await signIn(service);
    const sid = decode(login.refresh_token).sid;
    expect(typeof sid).toBe('string');
    expect(decode(login.access_token).sid).toBe(sid);

    const next = await service.refresh(login.refresh_token, {} as any);
    expect(decode(next.refresh_token).sid).toBe(sid);
    expect(decode(next.access_token).sid).toBe(sid);
  });

  it('presenting a replaced refresh token ends the session for every holder', async () => {
    const { rows, prisma } = sessionTable();
    const { service, sessions } = makeAuth(prisma);
    const warn = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
    const login = await signIn(service);
    const sid = decode(login.refresh_token).sid;

    // Someone with a copy refreshes first …
    const thief = await service.refresh(login.refresh_token, {} as any);
    // … and later (past the grace period, on another instance) the owner presents the
    // replaced token: the session ends.
    ageRotation(rows, sid, 31_000);
    (service as any).recentRotations.clear();
    await expect(service.refresh(login.refresh_token, {} as any)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(rows.has(sid)).toBe(false);
    expect(sessions.invalidate).toHaveBeenCalledWith(sid);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(sid));

    // The copy's newest token no longer works either.
    await expect(service.refresh(thief.refresh_token, {} as any)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('a session cannot be refreshed past its maximum age', async () => {
    process.env.SESSION_MAX_AGE_DAYS = '30';
    const { rows, prisma } = sessionTable();
    const { service } = makeAuth(prisma);
    const login = await signIn(service);
    const sid = decode(login.refresh_token).sid;

    // Signed in 29 days and 23 hours ago: the new refresh token ends with the session.
    const createdAt = new Date(Date.now() - 30 * DAY + 60 * 60 * 1000);
    rows.get(sid).createdAt = createdAt;
    const next = await service.refresh(login.refresh_token, {} as any);
    expect(decode(next.refresh_token).exp * 1000).toBeLessThanOrEqual(createdAt.getTime() + 30 * DAY);

    // Past the maximum age the session ends, whatever the row's expiry says.
    rows.get(sid).createdAt = new Date(Date.now() - 31 * DAY);
    await expect(service.refresh(next.refresh_token, {} as any)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(rows.has(sid)).toBe(false);
  });

  it("signing in ends this service's oldest sessions beyond the cap and removes its expired rows", async () => {
    process.env.SESSION_MAX_PER_USER = '3';
    const { rows, prisma } = sessionTable();
    rows.set('expired', { id: 'expired', userId: 'u', token: hashToken('old'), createdAt: new Date(Date.now() - 10 * DAY), expiresAt: new Date(Date.now() - DAY) });
    rows.set('other-user', { id: 'other-user', userId: 'v', token: hashToken('v'), createdAt: new Date(0), expiresAt: new Date(Date.now() - DAY) });
    const { service, sessions } = makeAuth(prisma);

    const sids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const login = await signIn(service);
      const sid = decode(login.refresh_token).sid;
      rows.get(sid).createdAt = new Date(Date.now() - (10 - i) * 60_000); // sign-ins in order
      sids.push(sid);
    }
    await signIn(service);

    const mine = [...rows.values()].filter((r) => r.userId === 'u');
    expect(mine).toHaveLength(3);
    expect(rows.has('expired')).toBe(false);
    expect(rows.has('other-user')).toBe(true); // other users' rows are not touched
    expect(rows.has(sids[0])).toBe(false);
    expect(sessions.invalidate).toHaveBeenCalledWith(sids[0]);
  });

  it('refresh tokens from the 2026-12-17 build (no session id) still rotate once', async () => {
    const { rows, prisma } = sessionTable();
    const { service } = makeAuth(prisma);
    const legacy = signRefresh({ sub: 'u', pwv: passwordFingerprint('H') });
    rows.set('old', { id: 'old', userId: 'u', token: hashToken(legacy), createdAt: new Date(), expiresAt: new Date(Date.now() + DAY) });

    const next = await service.refresh(legacy, {} as any);
    expect(decode(next.refresh_token).sid).toBe('old');
    (service as any).recentRotations.clear();
    await expect(service.refresh(legacy, {} as any)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
