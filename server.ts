import './src/lib/authTestMode.ts';
import 'dotenv/config';
import cookieParser from 'cookie-parser';
import { sql } from 'drizzle-orm';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { validateDatabaseTlsConfiguration } from './src/db/connection.ts';
import { db, createPool } from './src/db/index.ts';
import { ensureSeeded } from './src/db/seed.ts';
import { buildLlmsFullTxt, buildLlmsTxt } from './src/lib/llmsTxt.ts';
import { buildRobotsTxt, buildSitemapXml } from './src/lib/seoSitemap.ts';
import { getPublicRouteMeta, injectPublicRouteMetadata } from './src/lib/publicRouteMeta.ts';
import {
  createPublicHtmlRequestHandler,
  resolvePublicOriginFromRequest,
} from './src/server/publicHtml.ts';
import {
  queryPublicHubSlugsForSitemap,
  queryPublicPropertiesForSitemap,
  queryPublicPropertySummariesForLlms,
  resolveDynamicPublicRouteSeo,
} from './src/server/publicSeoData.ts';
import { validateSessionSecret } from './src/lib/security.ts';
import { isLocalAuthTestMode } from './src/lib/authTestMode.ts';
import { createRequestIdMiddleware } from './src/middleware/requestId.ts';
import { apiErrorHandler } from './src/middleware/apiErrorHandler.ts';
import { createCsrfOriginGuard, createSecurityHeadersMiddleware } from './src/middleware/security.ts';
import { logServerError, logServerInfo } from './src/server/safeLogger.ts';
import { startInProcessBillingScheduler } from './src/server/autoBillingCatchup.ts';
import { validateProductionStartupConfig } from './src/server/startupConfig.ts';
import { accountRouter } from './src/server/routes/account.ts';
import { adminAuthRouter } from './src/server/routes/adminAuth.ts';
import { authRouter } from './src/server/routes/auth.ts';
import { billingRouter } from './src/server/routes/billing.ts';
import { logbookRouter } from './src/server/routes/logbook.ts';
import { cronRouter } from './src/server/routes/cron.ts';
import { dashboardRouter } from './src/server/routes/dashboard.ts';
import { filesRouter } from './src/server/routes/files.ts';
import { operationsRouter } from './src/server/routes/operations.ts';
import { invitationsRouter } from './src/server/routes/invitations.ts';
import { platformRouter } from './src/server/routes/platform.ts';
import { propertiesRouter } from './src/server/routes/properties.ts';
import { publicRouter } from './src/server/routes/public.ts';
import { registrationsRouter } from './src/server/routes/registrations.ts';
import { tenantPortalRouter } from './src/server/routes/tenantPortal.ts';
import { tenantsRouter } from './src/server/routes/tenants.ts';
import { createWhatsAppWebhookRouter } from './src/server/routes/whatsappWebhook.ts';
import { createWhatsAppRouter } from './src/server/routes/whatsapp.ts';
import { createResendWebhookRouter } from './src/server/routes/resendWebhook.ts';
import { createSubscriptionWebhookRouter } from './src/server/routes/subscriptionWebhook.ts';
import { subscriptionBillingRouter } from './src/server/routes/subscriptionBilling.ts';
import { notificationWalletRouter } from './src/server/routes/notificationWallet.ts';
import { notificationCampaignRouter } from './src/server/routes/notificationCampaigns.ts';
import { whatsappWebhookRepository } from './src/server/whatsappWebhookDatabaseRepository.ts';

async function startServer() {
  validateSessionSecret();
  validateDatabaseTlsConfiguration();
  validateProductionStartupConfig();

  const app = express();
  app.set('trust proxy', 1);
  app.use(createRequestIdMiddleware());
  app.use(createSecurityHeadersMiddleware());
  const configuredPort = process.env.PORT;
  const PORT = configuredPort === undefined ? 3000 : Number(configuredPort);
  if (
    (configuredPort !== undefined && !/^\d+$/.test(configuredPort.trim())) ||
    !Number.isInteger(PORT) ||
    PORT < 1 ||
    PORT > 65535
  ) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  app.use(
    '/api/webhooks/whatsapp',
    createWhatsAppWebhookRouter(whatsappWebhookRepository)
  );
  app.use('/api/webhooks/resend', createResendWebhookRouter());
  app.use(
    '/api/webhooks/subscription-payments',
    createSubscriptionWebhookRouter()
  );
  app.use('/api/files/upload', express.json({ limit: '28mb' }));
  app.use(express.json({ limit: '8mb' }));
  app.use(cookieParser());
  app.use('/api', createCsrfOriginGuard());

  // Serve generated PG property imagery cleanly in both dev & prod (allow Vite ?import module requests through)
  const assetsImagesDir = path.resolve(process.cwd(), 'src/assets/images');
  if (fs.existsSync(assetsImagesDir)) {
    const staticAssets = express.static(assetsImagesDir);
    app.use('/src/assets/images', (req, res, next) => {
      if ('import' in req.query || 'raw' in req.query) {
        return next();
      }
      return staticAssets(req, res, next);
    });
  }

  // API routes
  app.get('/api/health', async (req, res) => {
    try {
      await db.execute(sql`SELECT 1`);
      res.status(200).json({ ok: true, service: 'pgdesk' });
    } catch (err) {
      logServerError('health.check_failed', err, { req, res });
      res.status(503).json({ ok: false, service: 'pgdesk' });
    }
  });

  app.use('/api/auth', authRouter);
  app.use('/api/invitations', invitationsRouter);
  app.use('/api/platform', platformRouter);
  app.use('/api/account', accountRouter);
  app.use('/api/admin', adminAuthRouter);
  app.use('/api/public', publicRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/properties', propertiesRouter);
  app.use('/api/registrations', registrationsRouter);
  app.use('/api/tenants', tenantsRouter);
  app.use('/api/billing', billingRouter);
  app.use('/api/logbook', logbookRouter);
app.use('/api/subscription-billing', subscriptionBillingRouter);
app.use('/api/notification-wallet', notificationWalletRouter);
app.use('/api/notification-campaigns', notificationCampaignRouter);
  app.use('/api/tenant', tenantPortalRouter);
  app.use('/api/cron', cronRouter);
  app.use('/api/files', filesRouter);
  app.use('/api/whatsapp', createWhatsAppRouter());
  app.use('/api', operationsRouter);
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });
  app.use('/api', apiErrorHandler);

  // SEO sitemap.xml, robots.txt, and AI llms.txt endpoints for search & generative engines
  app.get('/sitemap.xml', async (req, res) => {
    const baseUrl = resolvePublicOriginFromRequest(req);
    try {
      const [props, hubSlugs] = await Promise.all([
        queryPublicPropertiesForSitemap(),
        queryPublicHubSlugsForSitemap(),
      ]);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400');
      res.send(buildSitemapXml(baseUrl, props, hubSlugs));
    } catch (err) {
      logServerError('sitemap.generation_failed', err, { req, res });
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.send(buildSitemapXml(baseUrl));
    }
  });

  app.get('/robots.txt', (req, res) => {
    const baseUrl = resolvePublicOriginFromRequest(req);
    res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400');
    res.type('text/plain; charset=utf-8');
    res.send(buildRobotsTxt(baseUrl));
  });

  app.get('/llms.txt', (req, res) => {
    const baseUrl = resolvePublicOriginFromRequest(req);
    res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400');
    res.type('text/plain; charset=utf-8');
    res.send(buildLlmsTxt(baseUrl));
  });

  app.get('/llms-full.txt', async (req, res) => {
    const baseUrl = resolvePublicOriginFromRequest(req);
    res.setHeader('Cache-Control', 'public, max-age=1800, s-maxage=1800, stale-while-revalidate=86400');
    try {
      const summaries = await queryPublicPropertySummariesForLlms().catch(() => []);
      res.type('text/plain; charset=utf-8');
      res.send(buildLlmsFullTxt(baseUrl, summaries));
    } catch (err) {
      logServerError('llms_full.generation_failed', err, { req, res });
      res.type('text/plain; charset=utf-8');
      res.send(buildLlmsFullTxt(baseUrl));
    }
  });

  // Vite middleware in dev, static dist in production
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
      envDir: isLocalAuthTestMode() ? false : undefined,
    });
    const devIndexPath = path.resolve(process.cwd(), 'index.html');
    app.get('*', async (req, res, next) => {
      if (path.posix.extname(req.path) || req.accepts('html') !== 'html') {
        return next();
      }
      const baseUrl = resolvePublicOriginFromRequest(req);
      const isDynamicSeoPath =
        req.path.startsWith('/pg/') ||
        req.path === '/hostels' ||
        req.path.startsWith('/hostels/');
      const dynamicOptions = isDynamicSeoPath
        ? await resolveDynamicPublicRouteSeo(req.path, baseUrl).catch(() => null)
        : null;
      if (!dynamicOptions && !getPublicRouteMeta(req.path)) {
        return next();
      }
      try {
        const rawHtml = fs.readFileSync(devIndexPath, 'utf8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        const html = injectPublicRouteMetadata(
          transformed,
          req.path,
          baseUrl,
          dynamicOptions ?? undefined
        );
        return res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(html);
      } catch (err) {
        return next(err);
      }
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');
    if (fs.existsSync(indexHtmlPath)) {
      app.use(express.static(distDir, { index: false }));
      app.get('*', createPublicHtmlRequestHandler(indexHtmlPath, resolveDynamicPublicRouteSeo));
    } else {
      logServerError('startup.dist_missing', new Error('Frontend dist bundle not found.'));
      app.get('*', (_req, res) => {
        res.status(503).send('Application bundle is unavailable.');
      });
    }
  }

  const bindHost = isLocalAuthTestMode() ? '127.0.0.1' : '0.0.0.0';
  const httpServer = app.listen(PORT, bindHost, () => {
    logServerInfo('server.listening', {
      context: { host: bindHost, port: PORT },
    });
    startInProcessBillingScheduler();
    void (async () => {
      try {
        await ensureSeeded();
      } catch (err) {
        logServerError('startup.seed_check_failed', err);
      }
    })();
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logServerInfo('server.shutdown_initiated', { context: { signal } });
    const forceTimer = setTimeout(() => {
      logServerError('server.shutdown_timeout', new Error('Forced shutdown after 10s'));
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    httpServer.close(() => {
      void createPool()
        .end()
        .catch((err) => {
          logServerError('server.pool_close_failed', err);
        })
        .finally(() => {
          clearTimeout(forceTimer);
          process.exit(0);
        });
    });
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  logServerError('process.unhandled_rejection', reason);
});

process.on('uncaughtException', (err) => {
  logServerError('process.uncaught_exception', err);
  process.exit(1);
});

startServer().catch((err) => {
  logServerError('server.start_failed', err);
  process.exit(1);
});
