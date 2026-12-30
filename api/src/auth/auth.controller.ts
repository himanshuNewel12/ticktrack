import { Controller, Get, Post, Body, Req, Res, UseGuards, HttpCode } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { LogoutDto, RefreshTokenDto } from './dto/refresh-token.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { CurrentUser } from './decorators/current-user.decorator';
import { Public } from './decorators/public.decorator';

/** Per-client limit for credential endpoints, on top of the per-account lock-out. */
// Login is anonymous, so it is counted per client address; everyone behind one office or
// carrier address shares this allowance (AUTH_RATE_LIMIT_PER_MIN, default 20; size it for
// the largest office, finding T-01). Refresh with a valid refresh token is counted per
// session instead (see throttlerIdentity). Password guessing is limited separately by the
// lock-out.
function authRateLimit(): number {
  const value = Number(process.env.AUTH_RATE_LIMIT_PER_MIN);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 20;
}
const AUTH_THROTTLE = { default: { limit: () => authRateLimit(), ttl: 60_000 } };

@ApiTags('Auth')
@ApiBearerAuth()
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(private authService: AuthService) {}

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get current user profile' })
  async getProfile(@CurrentUser() actor: any) {
    return this.authService.getProfile(actor.userId);
  }

  @Public()
  @Post('login')
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: 'Authenticate a user with email and password and issue access tokens' })
  async login(
    @Body() loginDto: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const user = await this.authService.validateUser(loginDto.email, loginDto.password, request.ip);
    return this.authService.login(user, response);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: 'Exchange a refresh token for a new token pair (the old refresh token stops working)' })
  async refresh(
    @Body() dto: RefreshTokenDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const token = dto.refresh_token ?? request.cookies?.['refresh_token'];
    // Who is asking: a repeat of a just-replaced token is answered only for the same client
    // (finding V-01).
    const deviceId = request.get('x-device-id');
    return this.authService.refresh(token, response, {
      ip: request.ip,
      userAgent: request.get('user-agent'),
      deviceId: typeof deviceId === 'string' ? deviceId.slice(0, 200) : undefined,
    });
  }

  @Post('logout')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Revoke the current session (or every session with allDevices)' })
  async logout(
    @Body() dto: LogoutDto,
    @CurrentUser() actor: any,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const token = dto.refresh_token ?? request.cookies?.['refresh_token'];
    return this.authService.logout(actor, token, dto.allDevices === true, response);
  }
}
