import { Injectable, UnauthorizedException, BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../notifications/email.service';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { CookieOptions, Response } from 'express';
import { ActiveUserService } from './active-user.service';
import { TokenRevocationService } from './token-revocation.service';
import { isLoginLocked } from './lockout';
import {
  accessTokenTtl,
  authCookiesEnabled,
  JWT_ALGORITHM,
  JWT_ISSUER,
  refreshTokenTtl,
} from './auth.config';

const INVALID_CREDENTIALS = 'Invalid email or password';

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
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private emailService: EmailService,
    private activeUsers: ActiveUserService,
    private revocation: TokenRevocationService,
  ) {}

  /**
   * Checks e-mail and password (finding F-06). Every failure, whatever the cause (unknown
   * e-mail, wrong password, deactivated or locked account), returns the same 401 and costs
   * one bcrypt comparison, so the response does not reveal which accounts exist.
   */
  async validateUser(email: string, pass: string): Promise<any> {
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

    if (!user || !user.isActive) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    if (isLoginLocked(user)) {
      // A lock-out in progress: do not count further attempts, so the window is not
      // extended by an attacker who keeps guessing.
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    if (!isMatch) {
      await this.handleFailedLogin(user.id);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    if (user.failedAttempts > 0) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedAttempts: 0 },
      });
      this.activeUsers.invalidate(user.id);
    }

    const { password, ...result } = user;
    return result;
  }

  /**
   * Counts a wrong password. Reaching MAX_FAILED_LOGINS starts a timed lock (see
   * lockout.ts); the account is never deactivated, so there is nothing to undo by hand.
   */
  private async handleFailedLogin(userId: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { failedAttempts: { increment: 1 } },
    });
    this.activeUsers.invalidate(userId);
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
   */
  private async issueTokens(user: { id: string; email: string; role: string; permissions: string[] }) {
    const payload = {
      email: user.email,
      sub: user.id,
      role: user.role,
      permissions: user.permissions,
    };

    const accessToken = this.jwtService.sign(payload, {
      jwtid: crypto.randomUUID(),
      issuer: JWT_ISSUER,
      expiresIn: accessTokenTtl() as any,
      algorithm: JWT_ALGORITHM,
    });
    const refreshToken = this.jwtService.sign(
      { sub: user.id, typ: 'refresh' },
      {
        secret: process.env.REFRESH_TOKEN_SECRET,
        jwtid: crypto.randomUUID(),
        issuer: JWT_ISSUER,
        expiresIn: refreshTokenTtl() as any,
        algorithm: JWT_ALGORITHM,
      },
    );

    const decoded = this.jwtService.decode(refreshToken) as { exp?: number } | null;
    const expiresAt = decoded?.exp
      ? new Date(decoded.exp * 1000)
      : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await this.prisma.refreshToken.create({
      data: { token: hashToken(refreshToken), userId: user.id, expiresAt },
    });

    return { accessToken, refreshToken };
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
    this.activeUsers.invalidate(record.userId);

    return { message: 'Password reset successful. You can now log in.' };
  }

  /**
   * Exchanges a refresh token for a new access + refresh token pair. The presented token is
   * deleted first (rotation), so each refresh token works once (finding F-08).
   */
  async refresh(refreshToken: string, response: Response) {
    const invalid = () => new UnauthorizedException('Invalid refresh token');
    if (!refreshToken) throw invalid();

    let payload: any;
    try {
      payload = this.jwtService.verify(refreshToken, {
        secret: process.env.REFRESH_TOKEN_SECRET,
        algorithms: [JWT_ALGORITHM],
      });
    } catch {
      throw invalid();
    }

    // Tokens issued before hashing was introduced were stored verbatim; accept them once.
    const deleted = await this.prisma.refreshToken.deleteMany({
      where: {
        userId: payload.sub,
        token: { in: [hashToken(refreshToken), refreshToken] },
        expiresAt: { gt: new Date() },
      },
    });
    if (deleted.count === 0) throw invalid();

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
    if (!user || !user.isActive || isLoginLocked(user)) throw invalid();

    const permissions = (user.role?.permissions ?? []).map((rp: any) => rp.permission.name);
    const tokens = await this.issueTokens({
      id: user.id,
      email: user.email,
      role: user.role.name,
      permissions,
    });

    this.setCookies(response, tokens.accessToken, tokens.refreshToken);

    return { access_token: tokens.accessToken, refresh_token: tokens.refreshToken };
  }

  /**
   * Ends the session: the current access token is revoked and the given refresh token
   * deleted. With `allDevices`, every refresh token of the user is deleted and every
   * access token issued so far is revoked.
   */
  async logout(
    actor: { userId: string; jti?: string; exp?: number },
    refreshToken: string | undefined,
    allDevices: boolean,
    response: Response,
  ) {
    this.revocation.revoke(actor.jti, actor.exp);

    if (allDevices) {
      this.revocation.revokeAllForUser(actor.userId);
      await this.prisma.refreshToken.deleteMany({ where: { userId: actor.userId } });
    } else if (refreshToken) {
      await this.prisma.refreshToken.deleteMany({
        where: { userId: actor.userId, token: { in: [hashToken(refreshToken), refreshToken] } },
      });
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
