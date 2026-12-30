import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { AllExceptionsFilter } from './common/filters/http-exception.filter';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { ProjectsModule } from './projects/projects.module';
import { TasksModule } from './tasks/tasks.module';
import { TaskTypeMasterModule } from './task-type-master/task-type-master.module';
import { TimesheetsModule } from './timesheets/timesheets.module';
import { AttendanceModule } from './attendance/attendance.module';
import { ActivitiesModule } from './activities/activities.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ListsModule } from './lists/lists.module';
import { FilesModule } from './files/files.module';
import { AppCrashLogsModule } from './app-crash-logs/app-crash-logs.module';
import { HealthController } from './health.controller';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { throttlerIdentity } from './common/rate-limit-identity';

/**
 * Mobile application API. Uses the same PostgreSQL database / tables as the main backend.
 * No ScheduleModule here on purpose: every cron job stays in the main backend so it runs once.
 */
@Module({
  imports: [
    // Signed-in traffic is counted per user, anonymous traffic per address (finding R-01).
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: 60000, limit: 100 }],
      getTracker: (req) => throttlerIdentity(req),
    }),
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [`.env.${process.env.NODE_ENV || 'development'}`, '.env'],
      expandVariables: true,
    }),
    PrismaModule,
    AuthModule,
    UsersModule,
    ProjectsModule,
    TasksModule,
    TaskTypeMasterModule,
    TimesheetsModule,
    AttendanceModule,
    ActivitiesModule,
    NotificationsModule,
    ListsModule,
    FilesModule,
    AppCrashLogsModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // Authentication is the default for every route; opt out with @Public().
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
})
export class AppModule {}
