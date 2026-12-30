import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './strategies/jwt.strategy';
import { ActiveUserService } from './active-user.service';
import { TokenRevocationService } from './token-revocation.service';
import { LoginAttemptService } from './lockout';
import { SessionService } from './session.service';
import { accessTokenTtl, JWT_ALGORITHM } from './auth.config';
import { PrismaModule } from '../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    PrismaModule,
    PassportModule,
    NotificationsModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        secret: configService.getOrThrow<string>('JWT_SECRET'),
        signOptions: {
          expiresIn: accessTokenTtl() as any,
          algorithm: JWT_ALGORITHM,
        },
        verifyOptions: { algorithms: [JWT_ALGORITHM] },
      }),
      inject: [ConfigService],
    }),
  ],
  providers: [AuthService, JwtStrategy, ActiveUserService, TokenRevocationService, LoginAttemptService, SessionService],
  controllers: [AuthController],
  exports: [AuthService],
})
export class AuthModule {}
