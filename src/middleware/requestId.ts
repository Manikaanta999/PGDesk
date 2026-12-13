import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import {
  REQUEST_ID_PATTERN,
  runWithRequestContext,
  toTrustedRequestId,
  type TrustedRequestId,
} from '../server/safeLogger.ts';

export const REQUEST_ID_HEADER = 'X-Request-Id';
export const SAFE_REQUEST_ID_PATTERN = REQUEST_ID_PATTERN;
export type { TrustedRequestId };

declare global {
  namespace Express {
    interface Request {
      requestId?: TrustedRequestId;
    }
  }
}

export function resolveRequestId(rawHeader: string | string[] | undefined): TrustedRequestId {
  if (typeof rawHeader === 'string' && !/[\r\n\u0000-\u001f\u007f]/.test(rawHeader)) {
    const trusted = toTrustedRequestId(rawHeader.trim());
    if (trusted) {
      return trusted;
    }
  }
  return crypto.randomUUID() as TrustedRequestId;
}

export function createRequestIdMiddleware(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const requestId = resolveRequestId(req.headers['x-request-id']);
    req.requestId = requestId;
    res.locals.requestId = requestId;
    res.setHeader(REQUEST_ID_HEADER, requestId);
    runWithRequestContext(
      {
        requestId,
        method: req.method,
        path: req.path,
      },
      () => next(),
    );
  };
}
