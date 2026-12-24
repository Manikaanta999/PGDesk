import fs from 'node:fs';
import type { NextFunction, Request, Response } from 'express';
import {
  injectPublicRouteMetadata,
  type InjectPublicRouteMetadataOptions,
} from '../lib/publicRouteMeta.ts';

export type DynamicPublicRouteResolver = (
  requestPath: string,
  baseUrl: string
) => Promise<InjectPublicRouteMetadataOptions | null>;

export function resolvePublicOriginFromRequest(req: Request): string {
  const configured = (process.env.APP_URL || '').trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  const host = req.get('host');
  if (host) {
    const proto = req.protocol === 'https' ? 'https' : 'http';
    return `${proto}://${host}`.replace(/\/+$/, '');
  }
  return 'https://pgmantra.in';
}

export function createPublicHtmlRequestHandler(
  indexHtmlPath: string,
  resolveDynamicRoute?: DynamicPublicRouteResolver
) {
  let cachedTemplate: string | null = null;

  return async (req: Request, res: Response, next?: NextFunction) => {
    try {
      if (!cachedTemplate) {
        cachedTemplate = fs.readFileSync(indexHtmlPath, 'utf8');
      }
      const baseUrl = resolvePublicOriginFromRequest(req);
      const dynamicOptions = resolveDynamicRoute
        ? await resolveDynamicRoute(req.path, baseUrl).catch(() => null)
        : null;
      const html = injectPublicRouteMetadata(
        cachedTemplate,
        req.path,
        baseUrl,
        dynamicOptions ?? undefined
      );
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.status(200).send(html);
    } catch (err) {
      if (next) return next(err);
      res.status(500).send('Unable to render page.');
    }
  };
}
