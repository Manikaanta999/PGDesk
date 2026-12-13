import type express from 'express';
import { logServerError } from '../server/safeLogger.ts';

export function apiErrorHandler(
  err: unknown,
  req: express.Request,
  res: express.Response,
  _next: express.NextFunction,
): void {
  const anyErr = err as {
    status?: number;
    statusCode?: number;
    type?: string;
    message?: string;
    code?: string;
  } | null;

  logServerError('api.unhandled_error', err, { req, res });

  const rawStatus =
    typeof anyErr?.statusCode === 'number'
      ? anyErr.statusCode
      : typeof anyErr?.status === 'number'
        ? anyErr.status
        : undefined;
  const status =
    typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;

  if (res.headersSent) {
    _next(err);
    return;
  }

  res.status(status).json({
    code: status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'BAD_REQUEST',
    error:
      status >= 500
        ? 'Internal server error. Please try again.'
        : anyErr?.message || 'Invalid request',
  });
}
