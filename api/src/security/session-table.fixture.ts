/**
 * Test fixture (not shipped in dist/): an in-memory RefreshToken table and an AuthService
 * wired with a JWT signer configured exactly like AuthModule, including its default
 * access-token lifetime (finding U-01: a stub signer without it hid a signing error).
 */
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../auth/auth.service';
import { TokenRevocationService } from '../auth/token-revocation.service';
import { LoginAttemptService } from '../auth/lockout';
import { passwordFingerprint } from '../auth/password-fingerprint';
import { accessTokenTtl, JWT_ALGORITHM } from '../auth/auth.config';

export const DAY = 24 * 60 * 60 * 1000;
export const decode = (token: string) => new JwtService().decode(token) as any;

export const role = { name: 'USER', permissions: [] };
export const user = { id: 'u', email: 'e', isActive: true, password: 'H', role };

/** The signer AuthModule registers. */
export function moduleJwtService() {
  return new JwtService({
    secret: process.env.JWT_SECRET,
    signOptions: { expiresIn: accessTokenTtl() as any, algorithm: JWT_ALGORITHM },
    verifyOptions: { algorithms: [JWT_ALGORITHM] },
  });
}

export function makeAuth(prisma: any) {
  const sessions = { invalidate: jest.fn(), invalidateUser: jest.fn() };
  const service = new AuthService(
    prisma,
    moduleJwtService(),
    {} as any,
    { invalidate: jest.fn() } as any,
    new TokenRevocationService(),
    new LoginAttemptService(),
    sessions as any,
  );
  return { service, sessions };
}

export function sessionTable() {
  const rows = new Map<string, any>();
  const matches = (row: any, where: any) =>
    Object.entries(where).every(([key, value]: [string, any]) => {
      if (key === 'id' && value?.in) return value.in.includes(row.id);
      if (key === 'expiresAt' && value?.lte) return row.expiresAt <= value.lte;
      return row[key] === value;
    });
  const prisma: any = {
    user: { findUnique: jest.fn().mockResolvedValue(user), count: jest.fn().mockResolvedValue(0) },
    refreshToken: {
      create: jest.fn(async ({ data }: any) => {
        rows.set(data.id, { ...data });
        return { id: data.id };
      }),
      findFirst: jest.fn(async ({ where }: any) => [...rows.values()].find((r) => matches(r, where)) ?? null),
      findUnique: jest.fn(async ({ where }: any) => rows.get(where.id) ?? null),
      findMany: jest.fn(async ({ where }: any) =>
        [...rows.values()].filter((r) => matches(r, where)).sort((x, y) => y.createdAt - x.createdAt),
      ),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = [...rows.values()].filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        const hit = [...rows.values()].filter((r) => matches(r, where));
        hit.forEach((r) => rows.delete(r.id));
        return { count: hit.length };
      }),
    },
  };
  return { rows, prisma };
}

export const signIn = (service: AuthService) =>
  service.login({ ...user, passwordFingerprint: passwordFingerprint('H') }, {} as any);

/** Moves a session's last rotation into the past, as if `ms` had passed since. */
export function ageRotation(rows: Map<string, any>, sid: string, ms: number) {
  rows.get(sid).expiresAt = new Date(rows.get(sid).expiresAt.getTime() - ms);
}
