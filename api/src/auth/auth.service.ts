import { Injectable, UnauthorizedException, BadRequestException, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../notifications/email.service';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { CookieOptions, Response } from 'express';
import { ActiveUserService } from './active-user.service';
import { TokenRevocationService } from './token-revocation.service';
import { LoginAttemptService } from './lockout';
import { passwordFingerprint } from './password-fingerprint';
import { SessionService } from './session.service';
import {
  accessTokenTtl,
  authCookiesEnabled,
  JWT_ALGORITHM,
  JWT_ISSUER,
  maxSessionsPerUser,
  refreshTokenTtlMs,
  sessionMaxAgeMs,
} from './auth.config';

const INVALID_CREDENTIALS = 'Invalid email or password';

/**
 * A refresh token that was exchanged less than this long ago is treated as a repeated or
 * parallel request from the same device, not as a copy (finding U-02). Ten seconds is enough
 * for a retry after a lost response and narrows the window for a copied token (finding V-01).
 */
const REFRESH_GRACE_MS = 10_000;

/** The client presenting a refresh token: address, user agent and optional app device id. */
export type RefreshClient = { ip?: string; userAgent?: string; deviceId?: string };

/**
 * A stable key for the client. With a device id from the app the id alone identifies the
 * device (its address may change between networks); otherwise address and user agent must
 * both match (finding V-01).
 */
function clientKey(client: RefreshClient): string {
  const basis = client.deviceId ? `d:${client.deviceId}` : `a:${client.ip ?? ''}|${client.userAgent ?? ''}`;
  return crypto.createHash('sha256').update(basis).digest('hex');
}

/** Only this service stores refresh tokens as SHA-256 hex; backend stores them as JWTs. */
const OUR_TOKEN_FORMAT = /^[0-9a-f]{64}$/;

type TokenPair = { access_token: string; refresh_token: string };

/**
 * Compared against when the e-mail is unknown, so a miss takes as long as a wrong password.
 * Generated once per process; its value is never used for anything else.
 */
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);

/** Refresh tokens are stored as SHA-256 hashes, never verbatim. */
export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** How long a freshly issued OTP stays usable. */
const OTP_TTL_MS = 2 * 60 * 1000;
/** Minimum gap between two OTP emails for the same account. */
const OTP_RESEND_COOLDOWN_MS = 30 * 1000;
/** Wrong guesses allowed before an OTP is burned. */
const MAX_OTP_ATTEMPTS = 5;
/** Window the user has to choose a new password after verifying the OTP. */
const RESET_TOKEN_TTL_MS = 10 * 60 * 1000;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  /**
   * Refreshes in progress, by presented token hash and client: parallel requests from the
   * same client share one result (finding V-01).
   */
  private readonly refreshesInFlight = new Map<string, Promise<TokenPair>>();
  /** Recent rotations on this instance, by the replaced token's hash (finding U-02). */
  private readonly recentRotations = new Map<
    string,
    { sessionId: string; at: number; client: string; result: TokenPair }
  >();

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private emailService: EmailService,
    private activeUsers: ActiveUserService,
    private revocation: TokenRevocationService,
    private loginAttempts: LoginAttemptService,
    private sessions: SessionService,
  ) {}

  /**
   * Checks e-mail and password (findings F-06, N-01). Every failure, whatever the cause
   * (unknown e-mail, wrong password, deactivated or locked), returns the same 401 and costs
   * one bcrypt comparison, so the response does not reveal which accounts exist. Lock-out
   * state lives in LoginAttemptService, never in the shared failedAttempts column.
   */
  async validateUser(email: string, pass: string, clientIp?: string): Promise<any> {
    const accountKey = email.trim().toLowerCase();

    const user = await this.prisma.user.findUnique({
      where: { email },
      include: {
        role: {
          include: {
            permissions: {
              include: { permission: { select: { name: true } } },
            },
          },
        },
      },
    });

    const isMatch = await bcrypt.compare(pass, user?.password ?? DUMMY_PASSWORD_HASH);

    if (this.loginAttempts.isLocked(accountKey, clientIp)) {
      // Locked: refuse without counting, so guessing cannot extend the lock.
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    // Under a distributed attack every attempt for the account is slowed, not refused (R-02).
    await this.loginAttempts.slowDown(accountKey);

    if (!user || !user.isActive || !isMatch) {
      this.loginAttempts.recordFailure(accountKey, clientIp);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    this.loginAttempts.recordSuccess(accountKey, clientIp);

    if (user.failedAttempts > 0) {
      // Clears a counter left by backend or by earlier builds of this service.
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedAttempts: 0 },
      });
      this.activeUsers.invalidate(user.id);
    }

    const { password, ...result } = user;
    return { ...result, passwordFingerprint: passwordFingerprint(password) };
  }

  async login(user: any, response: Response) {
    const permissions: string[] = (user.role?.permissions ?? []).map(
      (rp: any) => rp.permission.name,
    );

    const { accessToken, refreshToken } = await this.issueTokens({
      id: user.id,
      email: user.email,
      role: user.role.name,
      permissions,
      passwordFingerprint: user.passwordFingerprint,
    });

    this.setCookies(response, accessToken, refreshToken);

    // A user is a Reporting Authority if at least one active user reports to them.
    const subordinateCount = await this.prisma.user.count({
      where: { reportingAuthorityId: user.id, isActive: true },
    });

    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role.name,
        permissions,
        isReportingAuthority: subordinateCount > 0,
      },
    };
  }

  /**
   * Signs an access token and a refresh token. Only a SHA-256 hash of the refresh token is
   * stored (finding F-04); both tokens carry a unique jti and our issuer (finding F-08).
   *
   * The `RefreshToken` row is the session (finding R-03): a login creates it, and both
   * tokens carry its id as `sid` (finding T-02). On refresh, pass the existing session: the
   * row is rotated in place, and only if it still holds the presented token, so each
   * refresh token works once and the session id stays the same. A session never runs past
   * its sign-in time plus SESSION_MAX_AGE_DAYS, however often it is refreshed.
   */
  private async issueTokens(
    user: {
      id: string;
      email: string;
      role: string;
      permissions: string[];
      passwordFingerprint: string;
    },
    rotate?: { sessionId: string; previousTokenHash: string; createdAt: Date },
  ) {
    const sessionId = rotate?.sessionId ?? crypto.randomUUID();
    const createdAt = rotate?.createdAt ?? new Date();
    const sessionEnd = createdAt.getTime() + sessionMaxAgeMs();

    const now = Date.now();
    const ttlMs = refreshTokenTtlMs();
    const remainingMs = sessionEnd - now;
    if (remainingMs < 1000) throw new UnauthorizedException('Session expired, please sign in again');
    // The last refresh token of a session expires when the session does. The lifetime is
    // passed in seconds: a fixed `exp` in the payload clashes with the module's default
    // expiresIn and made signing fail (finding U-01).
    const lifetimeSeconds = Math.floor(Math.min(ttlMs, remainingMs) / 1000);
    const refreshToken = this.jwtService.sign(
      { sub: user.id, typ: 'refresh', pwv: user.passwordFingerprint, sid: sessionId },
      {
        secret: process.env.REFRESH_TOKEN_SECRET,
        jwtid: crypto.randomUUID(),
        issuer: JWT_ISSUER,
        algorithm: JWT_ALGORITHM,
        expiresIn: lifetimeSeconds,
      },
    );
    // The row's expiresAt is always rotation time + refresh lifetime, so the time of the
    // last rotation can be read back from it (finding U-02). The session end itself is
    // enforced from createdAt, here, on refresh and in SessionService.
    const expiresAt = new Date(now + ttlMs);

    if (rotate) {
      const rotated = await this.prisma.refreshToken.updateMany({
        where: { id: rotate.sessionId, userId: user.id, token: rotate.previousTokenHash },
        data: { token: hashToken(refreshToken), expiresAt },
      });
      if (rotated.count !== 1) throw new UnauthorizedException('Invalid refresh token');
    } else {
      await this.prisma.refreshToken.create({
        data: { id: sessionId, token: hashToken(refreshToken), userId: user.id, expiresAt, createdAt },
        select: { id: true },
      });
      await this.pruneSessions(user.id);
    }

    const accessToken = this.jwtService.sign(
      {
        email: user.email,
        sub: user.id,
        role: user.role,
        permissions: user.permissions,
        pwv: user.passwordFingerprint,
        sid: sessionId,
      },
      {
        jwtid: crypto.randomUUID(),
        issuer: JWT_ISSUER,
        expiresIn: accessTokenTtl() as any,
        algorithm: JWT_ALGORITHM,
      },
    );

    return { accessToken, refreshToken };
  }

  /**
   * After a sign-in: removes the user's expired sessions and, beyond SESSION_MAX_PER_USER,
   * ends the oldest (finding T-02). Only rows this service wrote are touched: backend
   * shares the table and stores its tokens unhashed (finding U-03).
   */
  private async pruneSessions(userId: string) {
    const now = Date.now();
    const rows = await this.prisma.refreshToken.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, token: true, createdAt: true, expiresAt: true },
    });
    const ours = rows.filter((row) => OUR_TOKEN_FORMAT.test(row.token));
    const ended = (row: (typeof ours)[number]) =>
      row.expiresAt.getTime() <= now || row.createdAt.getTime() + sessionMaxAgeMs() <= now;
    const ids = [
      ...ours.filter(ended),
      ...ours.filter((row) => !ended(row)).slice(maxSessionsPerUser()),
    ].map((row) => row.id);
    if (ids.length === 0) return;
    await this.prisma.refreshToken.deleteMany({ where: { userId, id: { in: ids } } });
    ids.forEach((id) => this.sessions.invalidate(id));
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        role: {
          include: {
            permissions: {
              include: { permission: { select: { name: true } } },
            },
          },
        },
      },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException('User not found or inactive');
    }

    const permissions: string[] = (user.role?.permissions ?? []).map(
      (rp: any) => rp.permission.name,
    );

    const subordinateCount = await this.prisma.user.count({
      where: { reportingAuthorityId: user.id, isActive: true },
    });

    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role.name,
      permissions,
      isReportingAuthority: subordinateCount > 0,
    };
  }

  /**
   * Step 1 — email a 6 digit OTP to the account owner.
   *
   * The response is deliberately identical whether or not the address belongs to
   * a real account, so this endpoint cannot be used to enumerate users. For the
   * same reason a request that arrives inside the resend cooldown is accepted
   * and silently ignored rather than rejected.
   */
  async forgotPassword(email: string) {
    const genericResponse = {
      message: 'If that email is registered, an OTP has been sent to it.',
      expiresInSeconds: OTP_TTL_MS / 1000,
      resendAfterSeconds: OTP_RESEND_COOLDOWN_MS / 1000,
    };

    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || !user.isActive) {
      return genericResponse;
    }

    const lastOtp = await this.prisma.passwordResetOtp.findFirst({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
    });

    if (lastOtp && Date.now() - lastOtp.createdAt.getTime() < OTP_RESEND_COOLDOWN_MS) {
      return genericResponse;
    }

    // randomInt is uniform and CSPRNG backed, unlike Math.random based schemes.
    const otp = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
    const otpHash = await bcrypt.hash(otp, 10);

    await this.prisma.$transaction([
      // Any OTP still outstanding for this user is void once a new one is issued.
      this.prisma.passwordResetOtp.updateMany({
        where: { userId: user.id, consumedAt: null },
        data: { consumedAt: new Date() },
      }),
      this.prisma.passwordResetOtp.create({
        data: {
          userId: user.id,
          otpHash,
          expiresAt: new Date(Date.now() + OTP_TTL_MS),
        },
      }),
    ]);

    await this.emailService.sendPasswordResetOtp(
      user.email,
      user.firstName ?? 'there',
      otp,
      OTP_TTL_MS / 60000,
    );

    return genericResponse;
  }

  /**
   * Step 2 — exchange a valid OTP for a short lived reset token. Holding that
   * token is what authorises step 3, so the password fields cannot be driven
   * straight from the client without passing through here.
   */
  async verifyOtp(email: string, otp: string) {
    const invalid = 'Invalid or expired OTP. Please request a new one.';

    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || !user.isActive) {
      throw new BadRequestException(invalid);
    }

    const record = await this.prisma.passwordResetOtp.findFirst({
      where: {
        userId: user.id,
        consumedAt: null,
        tokenHash: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!record) {
      throw new BadRequestException(invalid);
    }

    const matches = await bcrypt.compare(otp, record.otpHash);

    if (!matches) {
      const attempts = record.attempts + 1;
      const exhausted = attempts >= MAX_OTP_ATTEMPTS;

      await this.prisma.passwordResetOtp.update({
        where: { id: record.id },
        data: { attempts, ...(exhausted ? { consumedAt: new Date() } : {}) },
      });

      throw new BadRequestException(
        exhausted
          ? 'Too many incorrect attempts. Please request a new OTP.'
          : `Incorrect OTP. ${MAX_OTP_ATTEMPTS - attempts} attempt(s) remaining.`,
      );
    }

    const resetToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');

    await this.prisma.passwordResetOtp.update({
      where: { id: record.id },
      data: { tokenHash, expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS) },
    });

    return {
      resetToken,
      expiresInSeconds: RESET_TOKEN_TTL_MS / 1000,
      message: 'OTP verified. You can now set a new password.',
    };
  }

  /**
   * Step 3 — set the new password against a reset token from step 2.
   */
  async resetPassword(resetToken: string, newPassword: string) {
    const tokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');

    const record = await this.prisma.passwordResetOtp.findFirst({
      where: {
        tokenHash,
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      include: { user: true },
    });

    if (!record) {
      throw new BadRequestException('Invalid or expired reset session. Please start again.');
    }

    if (await bcrypt.compare(newPassword, record.user.password)) {
      throw new BadRequestException('New password must be different from your current password.');
    }

    const hashed = await bcrypt.hash(newPassword, 10);

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: record.userId },
        data: {
          password: hashed,
          passwordResetToken: null,
          passwordResetExpires: null,
          failedAttempts: 0,
        },
      }),
      this.prisma.passwordResetOtp.update({
        where: { id: record.id },
        data: { consumedAt: new Date() },
      }),
      // A password change invalidates every existing session.
      this.prisma.refreshToken.deleteMany({ where: { userId: record.userId } }),
    ]);
    this.revocation.revokeAllForUser(record.userId);
    this.sessions.invalidateUser(record.userId);
    this.activeUsers.invalidate(record.userId);

    return { message: 'Password reset successful. You can now log in.' };
  }

  /**
   * Exchanges a refresh token for a new access + refresh token pair. The session row is
   * rotated in place and only if it still holds the presented token, so each refresh token
   * works once (findings F-08, R-03). Presenting a replaced token of a live session ends
   * that session, and no session is refreshed past its maximum age (finding T-02).
   */
  async refresh(refreshToken: string, response: Response, client: RefreshClient = {}) {
    if (!refreshToken) throw new UnauthorizedException('Invalid refresh token');
    const clientId = clientKey(client);
    const key = `${hashToken(refreshToken)}:${clientId}`;
    let pending = this.refreshesInFlight.get(key);
    if (!pending) {
      pending = this.exchangeRefreshToken(refreshToken, clientId, client.ip).finally(() =>
        this.refreshesInFlight.delete(key),
      );
      this.refreshesInFlight.set(key, pending);
    }
    const tokens = await pending;
    this.setCookies(response, tokens.access_token, tokens.refresh_token);
    return tokens;
  }

  private async exchangeRefreshToken(
    refreshToken: string,
    clientId: string,
    clientIp: string | undefined,
  ): Promise<TokenPair> {
    const invalid = () => new UnauthorizedException('Invalid refresh token');

    let payload: any;
    try {
      payload = this.jwtService.verify(refreshToken, {
        secret: process.env.REFRESH_TOKEN_SECRET,
        algorithms: [JWT_ALGORITHM],
      });
    } catch {
      throw invalid();
    }

    if (payload?.typ !== 'refresh') throw invalid();

    // Only hashed tokens are accepted; tokens stored verbatim by earlier builds no longer
    // work (finding N-03).
    const presentedHash = hashToken(refreshToken);
    const now = new Date();
    let session: { id: string; token: string; expiresAt: Date; createdAt: Date } | null;
    if (typeof payload.sid === 'string') {
      session = await this.prisma.refreshToken.findFirst({
        where: { id: payload.sid, userId: payload.sub },
        select: { id: true, token: true, expiresAt: true, createdAt: true },
      });
      if (session && session.token !== presentedHash) {
        // Exchanged moments ago (finding U-02). A retry from the same client on this
        // instance gets the same answer, for a response that was lost. Any other repeat in
        // the window is refused but the session is kept, as the device holding the newest
        // token is fine. Every repeat is logged so a second address can be alerted on
        // (finding V-01).
        const replay = this.recentRotations.get(presentedHash);
        const rotatedAt = session.expiresAt.getTime() - refreshTokenTtlMs();
        const inWindow = now.getTime() - rotatedAt < REFRESH_GRACE_MS;
        if (replay && replay.sessionId === session.id && now.getTime() - replay.at < REFRESH_GRACE_MS) {
          const sameClient = replay.client === clientId;
          this.logger.warn(
            `Repeated refresh for session ${session.id} of user ${payload.sub} from ${clientIp ?? 'unknown address'}: ` +
              (sameClient ? 'same client, previous result returned' : 'different client, refused'),
          );
          if (sameClient) return replay.result;
          throw invalid();
        }
        if (inWindow) {
          this.logger.warn(
            `Repeated refresh for session ${session.id} of user ${payload.sub} from ${clientIp ?? 'unknown address'}: ` +
              'rotated elsewhere moments ago, refused',
          );
          throw invalid();
        }

        // A valid but replaced refresh token: it was copied and the copy (or the original)
        // has been used already. End the session for both holders (finding T-02).
        await this.prisma.refreshToken.deleteMany({ where: { id: session.id } });
        this.sessions.invalidate(session.id);
        this.logger.warn(
          `Replaced refresh token presented for session ${session.id} of user ${payload.sub}; session ended`,
        );
        throw invalid();
      }
    } else {
      // Issued by the 2026-12-17 build, before refresh tokens carried the session id.
      session = await this.prisma.refreshToken.findFirst({
        where: { userId: payload.sub, token: presentedHash },
        select: { id: true, token: true, expiresAt: true, createdAt: true },
      });
    }
    if (!session) throw invalid();
    if (session.expiresAt <= now || session.createdAt.getTime() + sessionMaxAgeMs() <= now.getTime()) {
      // Ended by age: a refusal, so the app signs in again (finding U-01).
      await this.prisma.refreshToken.deleteMany({ where: { id: session.id } });
      this.sessions.invalidate(session.id);
      throw invalid();
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: {
        role: {
          include: {
            permissions: { include: { permission: { select: { name: true } } } },
          },
        },
      },
    });
    // A password change since the token was issued ends the session (finding N-06).
    if (!user || !user.isActive || payload.pwv !== passwordFingerprint(user.password)) {
      await this.prisma.refreshToken.deleteMany({ where: { id: session.id } });
      this.sessions.invalidate(session.id);
      throw invalid();
    }

    const permissions = (user.role?.permissions ?? []).map((rp: any) => rp.permission.name);
    const tokens = await this.issueTokens(
      {
        id: user.id,
        email: user.email,
        role: user.role.name,
        permissions,
        passwordFingerprint: passwordFingerprint(user.password),
      },
      { sessionId: session.id, previousTokenHash: presentedHash, createdAt: session.createdAt },
    );
    const result = { access_token: tokens.accessToken, refresh_token: tokens.refreshToken };
    this.rememberRotation(presentedHash, session.id, clientId, result);
    return result;
  }

  private rememberRotation(previousHash: string, sessionId: string, client: string, result: TokenPair) {
    const now = Date.now();
    for (const [hash, entry] of this.recentRotations) {
      if (now - entry.at >= REFRESH_GRACE_MS) this.recentRotations.delete(hash);
    }
    if (this.recentRotations.size >= 10_000) this.recentRotations.clear();
    this.recentRotations.set(previousHash, { sessionId, at: now, client, result });
  }

  /**
   * Ends the session: its row is deleted, which ends the refresh token and every access
   * token of the session on all instances (finding R-03); the current access token is also
   * revoked locally at once. With `allDevices`, every session of the user ends.
   */
  async logout(
    actor: { userId: string; jti?: string; exp?: number; sid?: string },
    refreshToken: string | undefined,
    allDevices: boolean,
    response: Response,
  ) {
    if (actor.jti) {
      this.revocation.revoke(actor.jti, actor.exp);
    } else {
      // Tokens issued by backend carry no id; the only way to end one is a per-user
      // cut-off, which also ends this user's other sessions here (finding N-06).
      this.revocation.revokeAllForUser(actor.userId);
    }

    if (allDevices) {
      this.revocation.revokeAllForUser(actor.userId);
      await this.prisma.refreshToken.deleteMany({ where: { userId: actor.userId } });
      this.sessions.invalidateUser(actor.userId);
    } else {
      const sessionRows = [
        ...(actor.sid ? [{ id: actor.sid }] : []),
        ...(refreshToken ? [{ token: hashToken(refreshToken) }] : []),
      ];
      if (sessionRows.length > 0) {
        await this.prisma.refreshToken.deleteMany({ where: { userId: actor.userId, OR: sessionRows } });
      }
      this.sessions.invalidate(actor.sid);
    }

    if (authCookiesEnabled()) {
      response.clearCookie('access_token', this.getBaseCookieOptions());
      response.clearCookie('refresh_token', this.getBaseCookieOptions());
    }
    return { success: true };
  }

  private setCookies(response: Response, accessToken: string, refreshToken: string) {
    // The mobile app authenticates with the Bearer token from the response body; cookies
    // are only issued for browser clients that opt in (finding F-07).
    if (!authCookiesEnabled()) return;

    response.cookie('access_token', accessToken, {
      ...this.getBaseCookieOptions(),
      maxAge: 24 * 60 * 60 * 1000,
    });

    response.cookie('refresh_token', refreshToken, {
      ...this.getBaseCookieOptions(),
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
  }

  private getBaseCookieOptions(): CookieOptions {
    const sameSite = this.getCookieSameSite();
    const domain = process.env.COOKIE_DOMAIN?.trim();

    return {
      httpOnly: true,
      secure: this.getCookieSecure(sameSite),
      sameSite,
      path: '/',
      ...(domain ? { domain } : {}),
    };
  }

  private getCookieSameSite(): CookieOptions['sameSite'] {
    const configured = process.env.COOKIE_SAME_SITE?.trim().toLowerCase();

    if (configured === 'strict' || configured === 'lax' || configured === 'none') {
      return configured;
    }

    // Lax by default in every environment (finding F-07); 'none' must be chosen explicitly.
    return 'lax';
  }

  private getCookieSecure(sameSite: CookieOptions['sameSite']): boolean {
    if (sameSite === 'none') {
      return true;
    }

    const configured = process.env.COOKIE_SECURE?.trim().toLowerCase();

    if (configured === 'true') {
      return true;
    }

    if (configured === 'false') {
      return false;
    }

    return process.env.NODE_ENV === 'production';
  }
}
