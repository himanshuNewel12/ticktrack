import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { redactAndCap, sanitizeLogText } from '../redact';
import { recordThrottled } from '../throttle-log';
import { throttlerIdentity } from '../rate-limit-identity';

/** Stored request bodies are capped at this size (finding F-10). */
const MAX_STORED_BODY_BYTES = 4096;

/**
 * Client errors that are routine noise (auth failures, throttling, missing records).
 * They are logged to the console but not persisted to ErrorLog, so an anonymous caller
 * cannot grow the table by repeating them (finding F-10).
 */
const UNPERSISTED_STATUSES = new Set([
  HttpStatus.UNAUTHORIZED,
  HttpStatus.FORBIDDEN,
  HttpStatus.NOT_FOUND,
  HttpStatus.METHOD_NOT_ALLOWED,
  HttpStatus.PAYLOAD_TOO_LARGE,
  HttpStatus.TOO_MANY_REQUESTS,
]);

/**
 * Errors raised by the JSON / urlencoded body parsers before any route runs (finding
 * N-02). They are answered with the right 4xx status and never stored in ErrorLog: they
 * come before authentication, so storing them would let anyone grow the table.
 */
const BODY_PARSER_ERRORS: Record<string, { status: number; message: string }> = {
  'entity.parse.failed': { status: HttpStatus.BAD_REQUEST, message: 'Malformed request body' },
  'entity.too.large': { status: HttpStatus.PAYLOAD_TOO_LARGE, message: 'Request body too large' },
  'parameters.too.many': { status: HttpStatus.PAYLOAD_TOO_LARGE, message: 'Too many parameters' },
  'request.size.invalid': { status: HttpStatus.BAD_REQUEST, message: 'Malformed request body' },
  'request.aborted': { status: HttpStatus.BAD_REQUEST, message: 'Request aborted' },
  'encoding.unsupported': { status: HttpStatus.UNSUPPORTED_MEDIA_TYPE, message: 'Unsupported content encoding' },
  'charset.unsupported': { status: HttpStatus.UNSUPPORTED_MEDIA_TYPE, message: 'Unsupported charset' },
};

export function bodyParserError(exception: unknown): { status: number; message: string } | null {
  const e = exception as any;
  const type = e?.type ?? e?.cause?.type;
  return typeof type === 'string' ? BODY_PARSER_ERRORS[type] ?? null : null;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  constructor(private readonly prisma: PrismaService) {}

  async catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const parserError = bodyParserError(exception);
    if (parserError) {
      this.logger.warn(
        sanitizeLogText(`${request.method} ${request.url.split('?')[0]} ${parserError.status} - ${parserError.message}`, 600),
      );
      if (!response.headersSent) {
        response.status(parserError.status).json({
          statusCode: parserError.status,
          timestamp: new Date().toISOString(),
          path: sanitizeLogText(request.url.split('?')[0], 500),
          method: request.method,
          message: parserError.message,
        });
      }
      return;
    }

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const isServerError = status >= 500;
    const correlationId = randomUUID();

    // Detail kept for the server logs only.
    const internalMessage =
      exception instanceof HttpException
        ? exception.getResponse()
        : { message: (exception as Error)?.message ?? String(exception), statusCode: status };

    // What the client sees: for 5xx a generic message plus a correlation id that support can
    // look up in the logs; raw exception text never leaves the server (finding F-12).
    const clientMessage = isServerError
      ? { message: 'An unexpected error occurred. Please try again later.', correlationId }
      : typeof internalMessage === 'object'
        ? internalMessage
        : { message: internalMessage };

    const path = sanitizeLogText(request.url.split('?')[0], 500);
    const errorResponse = {
      statusCode: status,
      timestamp: new Date().toISOString(),
      path,
      method: request.method,
      ...(clientMessage as object),
    };

    // Console log: only 5xx are real errors (stderr / PM2 error log); 4xx are warnings (stdout)
    const logLine = sanitizeLogText(
      `[${correlationId}] ${request.method} ${path} ${status} - Error: ${JSON.stringify(internalMessage)}`,
      4000,
    );
    if (isServerError) {
      this.logger.error(logLine, exception instanceof Error ? exception.stack : undefined);
    } else if (status === HttpStatus.TOO_MANY_REQUESTS) {
      // Throttling is logged in aggregate, not once per request (finding R-01).
      recordThrottled(throttlerIdentity(request), 'throttler', path);
    } else {
      this.logger.warn(logLine);
    }

    // Unmatched routes (bot scans like /.env, /.git/HEAD, /wordpress/) are not app errors.
    const persist = !UNPERSISTED_STATUSES.has(status);

    // --- Write to ErrorLog table ---
    if (persist) {
      try {
        const rawMessage = (internalMessage as any)?.message ?? internalMessage;
        const errorMessage = sanitizeLogText(
          `[${correlationId}] ` +
            (Array.isArray(rawMessage)
              ? rawMessage.join('; ')
              : typeof rawMessage === 'string'
                ? rawMessage
                : JSON.stringify(rawMessage)),
          2000,
        );

        // Only capture stack trace for 500 errors (5xx)
        const errorStack =
          isServerError && exception instanceof Error
            ? (exception.stack ?? null)
            : null;

        // Derive module from URL: /api/v1/<module>/...
        const urlParts = path.split('/').filter(Boolean);
        const module = sanitizeLogText(urlParts[2] || urlParts[1] || 'GLOBAL', 100);

        const userId = (request as any).user?.userId ?? null;
        const hasKeys = (v: unknown) => v && typeof v === 'object' && Object.keys(v as object).length > 0;

        await (this.prisma as any).errorLog?.create({
          data: {
            method: request.method,
            url: path,
            module: module.toUpperCase(),
            statusCode: status,
            errorMessage,
            errorStack,
            userId,
            ipAddress: request.ip ?? null,
            // Credentials are redacted and bodies capped; auth bodies are never stored.
            requestBody:
              hasKeys(request.body) && !/\/auth(\/|$)/i.test(path)
                ? redactAndCap(request.body, MAX_STORED_BODY_BYTES)
                : undefined,
            requestQuery: hasKeys(request.query) ? redactAndCap(request.query, 1024) : undefined,
            requestParams: hasKeys(request.params) ? redactAndCap(request.params, 1024) : undefined,
          },
        });
      } catch (logErr) {
        // Never let logging failure crash the response
        this.logger.error('Failed to write ErrorLog entry', logErr as Error);
      }
    }
    // --- End ErrorLog ---

    if (response.headersSent) {
      return;
    }

    response.status(status).json(errorResponse);
  }
}
