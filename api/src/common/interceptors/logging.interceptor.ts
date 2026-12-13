import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { PrismaService } from '../../prisma/prisma.service';
import { requestContext } from '../request-context';
import { redactAndCap, sanitizeLogText } from '../redact';

/** Routes whose request bodies are never written to the audit log (credentials). */
const NO_BODY_AUDIT = /^\/api\/v\d+\/auth(\/|$)/i;

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  constructor(private prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest();
    const { method, url, ip, user } = request;
    const now = Date.now();

    // Backfill userId now that the JWT guard has resolved req.user
    const ctx = requestContext.getStore();
    if (ctx && user?.userId) {
      ctx.userId = user.userId;
      ctx.ip = ip ?? null;
    }

    return next.handle().pipe(
      tap(async () => {
        const delay = Date.now() - now;
        this.logger.log(`${method} ${sanitizeLogText(url, 500)} ${delay}ms`);

        // HTTP-level audit for mutation requests (complements Prisma middleware data-level audit)
        if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
          try {
            await this.prisma.auditLog.create({
              data: {
                action: `${method} ${sanitizeLogText(url.split("?")[0], 500)}`,
                module: url.split('/')[3] || url.split('/')[2] || 'GLOBAL',
                userId: user?.userId || null,
                // Bodies are redacted and size-capped; auth bodies are not stored at all
                // (finding F-04).
                details: {
                  body: NO_BODY_AUDIT.test(url.split('?')[0])
                    ? '[omitted]'
                    : (redactAndCap(request.body) as any),
                  params: redactAndCap(request.params, 1024) as any,
                  query: redactAndCap(request.query, 1024) as any,
                  duration: delay,
                },
                ipAddress: ip,
              },
            });
          } catch (err) {
            this.logger.error('Failed to create HTTP audit log', err);
          }
        }
      }),
    );
  }
}
