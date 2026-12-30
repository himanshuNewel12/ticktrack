import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { bodyParserError } from './filters/http-exception.filter';
import { sanitizeLogText } from './redact';

const logger = new Logger('BodyParser');

/**
 * Express error handler registered straight after the body parsers (finding N-02).
 * Nest turns JSON syntax errors into a plain BadRequestException and loses the parser's
 * error type, so they are answered here instead: 400 / 413 / 415 with a fixed message,
 * a one-line warning, and nothing written to the ErrorLog table. Other errors go on.
 */
export function bodyParserErrorHandler(err: unknown, req: Request, res: Response, next: NextFunction) {
  const mapped = bodyParserError(err);
  if (!mapped) return next(err);

  const path = sanitizeLogText(req.originalUrl.split('?')[0], 500);
  logger.warn(sanitizeLogText(`${req.method} ${path} ${mapped.status} - ${mapped.message}`, 600));
  if (res.headersSent) return;
  res.status(mapped.status).json({
    statusCode: mapped.status,
    timestamp: new Date().toISOString(),
    path,
    method: req.method,
    message: mapped.message,
  });
}
