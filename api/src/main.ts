import compression from 'compression';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Logger, ValidationPipe, VersioningType } from '@nestjs/common';
import { SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { buildSwaggerConfig } from './swagger.config';
import { SensitiveDataInterceptor } from './common/interceptors/sensitive-data.interceptor';
import { requestContext } from './common/request-context';
import { assertAuthSecrets, assertSessionSettings } from './auth/auth.config';
import { createPreParseRateLimit } from './common/pre-parse-rate-limit';
import { bodyParserErrorHandler } from './common/body-parser-errors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';

const logger = new Logger('Bootstrap');

/** Largest JSON / form body accepted; larger bodies get 413 (finding N-02). */
const MAX_BODY_SIZE = '256kb';

/**
 * Which proxies may set X-Forwarded-For (finding F-09). TRUST_PROXY accepts the Express
 * values: a hop count, "loopback", or a comma-separated list of addresses / CIDRs.
 * Default in production is "loopback": only a reverse proxy on the same host is trusted,
 * so a client reaching the port directly cannot choose its own IP.
 */
function resolveTrustProxy(): boolean | number | string | string[] {
  const raw = process.env.TRUST_PROXY?.trim();
  if (!raw) return process.env.NODE_ENV === 'production' ? 'loopback' : false;
  if (raw === 'false') return false;
  if (raw === 'true') {
    logger.warn('TRUST_PROXY=true trusts every hop; clients can spoof their IP. Use a hop count or address list.');
    return true;
  }
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw.split(',').map((v) => v.trim()).filter(Boolean);
}

/** Swagger is off in production unless SWAGGER_ENABLED=true (finding F-11). */
function swaggerEnabled(): boolean {
  const flag = process.env.SWAGGER_ENABLED?.trim().toLowerCase();
  if (flag === 'true') return true;
  if (flag === 'false') return false;
  return process.env.NODE_ENV !== 'production';
}

async function bootstrap() {
  assertAuthSecrets(logger);
  assertSessionSettings();

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  const isProduction = process.env.NODE_ENV === 'production';

  app.set('trust proxy', resolveTrustProxy());

  // Helmet first, so every response (Swagger included) carries the security headers.
  app.use(helmet({ crossOriginResourcePolicy: false }));
  // Gzip JSON responses: task lists shrink to a fraction of their size over mobile data.
  app.use(compression({ threshold: 1024 }));
  // Limit per address before any body is parsed, so malformed / oversized bodies are
  // throttled too (finding N-02).
  app.use(createPreParseRateLimit());
  app.useBodyParser('json', { limit: MAX_BODY_SIZE });
  app.useBodyParser('urlencoded', { limit: MAX_BODY_SIZE, extended: true });
  app.use(bodyParserErrorHandler);
  app.use(cookieParser());

  // Per-request AsyncLocalStorage context for userId propagation to Prisma middleware
  app.use((req: any, _res: any, next: () => void) => {
    requestContext.run({ userId: null, ip: req.ip ?? null }, next);
  });

  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
  );
  app.useGlobalInterceptors(new SensitiveDataInterceptor());

  if (swaggerEnabled()) {
    const document = SwaggerModule.createDocument(app, buildSwaggerConfig());
    SwaggerModule.setup('api/docs', app, document);
  }

  // CORS only matters for browser clients; the mobile app is not subject to it. Origins
  // are never reflected: without FRONTEND_URL, production allows no cross-origin calls
  // (finding F-07) and development allows localhost only.
  const allowedOrigins = (process.env.FRONTEND_URL ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean);
  if (allowedOrigins.length === 0 && isProduction) {
    logger.warn('FRONTEND_URL is empty: cross-origin browser requests are disabled');
  }
  app.enableCors({
    origin:
      allowedOrigins.length > 0
        ? allowedOrigins
        : isProduction
          ? false
          : [/^https?:\/\/localhost(:\d+)?$/, /^https?:\/\/127\.0\.0\.1(:\d+)?$/],
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
    allowedHeaders: 'Content-Type, Accept, Authorization, X-Requested-With',
  });

  // Bind to loopback by default so only the local reverse proxy can reach the service
  // (finding F-09). Set HOST to a private interface address if the proxy is elsewhere.
  const port = Number(process.env.PORT) || 4002;
  const host = process.env.HOST?.trim() || '127.0.0.1';
  await app.listen(port, host);
  const dbUrl = process.env.DATABASE_URL ?? '(not set)';
  logger.log(`DB host/name: ${dbUrl.replace(/:\/\/[^@]*@/, '://***@')}`);
  logger.log(`NODE_ENV: ${process.env.NODE_ENV}`);
  logger.log(`Application API is listening on ${host}:${port}`);
}
bootstrap();
