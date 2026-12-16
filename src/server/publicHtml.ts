import fs from 'node:fs';
import type { Request, Response } from 'express';
import { injectPublicRouteMetadata } from '../lib/publicRouteMeta.ts';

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

export function createPublicHtmlRequestHandler(indexHtmlPath: string) {
  let cachedTemplate: string | null = null;

  return (req: Request, res: Response) => {
    if (!cachedTemplate) {
      cachedTemplate = fs.readFileSync(indexHtmlPath, 'utf8');
    }
    const baseUrl = resolvePublicOriginFromRequest(req);
    const html = injectPublicRouteMetadata(cachedTemplate, req.path, baseUrl);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(html);
  };
}
