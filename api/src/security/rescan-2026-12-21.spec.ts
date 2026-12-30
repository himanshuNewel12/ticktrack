/**
 * Regression tests for the rescan of build 2026-12-21 (finding V-01): a just-replaced refresh
 * token is answered again only for the same client, within a shorter window, and every repeat
 * is logged.
 */
import 'reflect-metadata';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret-1234';
process.env.REFRESH_TOKEN_SECRET = process.env.REFRESH_TOKEN_SECRET || 'refresh-secret-refresh-secret-refresh-1';

import { UnauthorizedException } from '@nestjs/common';

import { ageRotation, decode, makeAuth, sessionTable, signIn } from './session-table.fixture';

const OWNER = { ip: '198.51.100.7', userAgent: 'TickTrack/1.0 (Android)' };
const ATTACKER = { ip: '203.0.113.50', userAgent: 'TickTrack/1.0 (Android)' };

function setup() {
  const { rows, prisma } = sessionTable();
  const { service } = makeAuth(prisma);
  const warn = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
  return { rows, service, warn };
}

describe('V-01 repeat of a just-replaced refresh token', () => {
  it('a retry from the same client gets the same tokens, and is logged', async () => {
    const { rows, service, warn } = setup();
    const login = await signIn(service);

    const first = await service.refresh(login.refresh_token, {} as any, OWNER);
    const retry = await service.refresh(login.refresh_token, {} as any, OWNER);
    expect(retry).toEqual(first);
    expect(rows.has(decode(login.refresh_token).sid)).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('same client, previous result returned'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(OWNER.ip));
  });

  it('a copy presented from another address in the window is refused, logged, and the session kept', async () => {
    const { rows, service, warn } = setup();
    const login = await signIn(service);
    const sid = decode(login.refresh_token).sid;

    const first = await service.refresh(login.refresh_token, {} as any, OWNER);
    await expect(service.refresh(login.refresh_token, {} as any, ATTACKER)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`session ${sid}`));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`${ATTACKER.ip}: different client, refused`));
    expect(rows.has(sid)).toBe(true);
    await expect(service.refresh(first.refresh_token, {} as any, OWNER)).resolves.toBeDefined();
  });

  it('a different user agent from the same address is a different client', async () => {
    const { service } = setup();
    const login = await signIn(service);

    await service.refresh(login.refresh_token, {} as any, OWNER);
    await expect(
      service.refresh(login.refresh_token, {} as any, { ip: OWNER.ip, userAgent: 'curl/8.0' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('with a device id the same device is recognised across addresses, another device is not', async () => {
    const { service } = setup();
    const login = await signIn(service);

    const first = await service.refresh(login.refresh_token, {} as any, { ...OWNER, deviceId: 'dev-1' });
    const retry = await service.refresh(login.refresh_token, {} as any, {
      ip: '192.0.2.99',
      userAgent: OWNER.userAgent,
      deviceId: 'dev-1',
    });
    expect(retry).toEqual(first);
    await expect(
      service.refresh(login.refresh_token, {} as any, { ...OWNER, deviceId: 'dev-2' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('parallel requests from different clients do not share one result', async () => {
    const { service } = setup();
    const login = await signIn(service);

    const results = await Promise.allSettled([
      service.refresh(login.refresh_token, {} as any, OWNER),
      service.refresh(login.refresh_token, {} as any, ATTACKER),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('the window is 10 seconds: after it, the replaced token ends the session', async () => {
    const { rows, service, warn } = setup();
    const login = await signIn(service);
    const sid = decode(login.refresh_token).sid;

    await service.refresh(login.refresh_token, {} as any, OWNER);
    ageRotation(rows, sid, 11_000);
    for (const entry of (service as any).recentRotations.values()) entry.at -= 11_000;
    await expect(service.refresh(login.refresh_token, {} as any, OWNER)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(rows.has(sid)).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('session ended'));
  });
});
