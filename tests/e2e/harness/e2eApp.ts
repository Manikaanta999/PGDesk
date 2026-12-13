import '../helpers/safeEnv.ts';
import cookieParser from 'cookie-parser';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { Buffer } from 'node:buffer';
import type { HarnessContext } from './context.ts';
import { createAuthRouters } from './routes/authRoutes.ts';
import { createBillingRouters } from './routes/billingRoutes.ts';
import { createFilesNotificationPlatformRouters } from './routes/filesNotificationPlatformRoutes.ts';
import { createOperationsAndPublicRouters } from './routes/operationsRoutes.ts';
import { createPropertyAndDashboardRouters } from './routes/propertyRoutes.ts';
import { createTenantRouters } from './routes/tenantRoutes.ts';

export interface E2EAppBundle {
  app: Express;
  services: {
    enqueueRentReminders: (asOfDate: string) => number;
    processNotificationOutbox: (limit?: number) => Promise<{
      processedCount: number;
      sentCount: number;
      deliveredCount: number;
      failedCount: number;
      skippedCount: number;
    }>;
    cleanupExpiredUploads: () => number;
    runBillingCycleForOrg: ReturnType<typeof createBillingRouters>['runBillingCycleForOrg'];
  };
}

export function createE2EApp(ctx: HarnessContext): E2EAppBundle {
  const app = express();
  app.set('trust proxy', 1);

  app.use(ctx.securityHeadersMiddleware);
  app.use(
    express.json({
      limit: '8mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );
  app.use(cookieParser());
  app.use(ctx.csrfOriginGuard);

  app.get('/api/health', (_req: Request, res: Response) => {
    res.status(200).json({ ok: true, service: 'pgdesk-e2e' });
  });

  const { authRouter, accountRouter, adminRouter, invitationsRouter, deliverInvitationEmailOrUrl } =
    createAuthRouters(ctx);
  const { propertiesRouter, dashboardRouter } = createPropertyAndDashboardRouters(ctx);
  const { tenantsRouter, tenantPortalRouter } = createTenantRouters(ctx);
  const { billingRouter, gatewayRouter, runBillingCycleForOrg } = createBillingRouters(ctx);
  const { operationsRouter, publicRouter } = createOperationsAndPublicRouters(
    ctx,
    deliverInvitationEmailOrUrl
  );
  const {
    filesRouter,
    notificationsRouter,
    webhooksRouter,
    platformRouter,
    cronRouter,
    cleanupExpiredUploads,
  } = createFilesNotificationPlatformRouters(ctx, deliverInvitationEmailOrUrl, runBillingCycleForOrg);

  app.use('/api/auth', authRouter);
  app.use('/api/invitations', invitationsRouter);
  app.use('/api/platform', platformRouter);
  app.use('/api/account', accountRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/public', publicRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/properties', propertiesRouter);
  app.use('/api/tenants', tenantsRouter);
  app.use('/api/billing', billingRouter);
  app.use('/api/payments/gateway', gatewayRouter);
  app.use('/api/tenant', tenantPortalRouter);
  app.use('/api/files', filesRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/webhooks', webhooksRouter);
  app.use('/api/cron', cronRouter);
  app.use('/api', operationsRouter);

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const anyErr = err as { status?: number; message?: string } | null;
    const status =
      typeof anyErr?.status === 'number' && anyErr.status >= 400 && anyErr.status < 600
        ? anyErr.status
        : 500;
    res.status(status).json({
      code: status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'BAD_REQUEST',
      error: status >= 500 ? 'Internal server error. Please try again.' : anyErr?.message || 'Invalid request',
    });
  });

  return {
    app,
    services: {
      enqueueRentReminders: (asOfDate: string) => ctx.enqueueRentReminders(asOfDate),
      processNotificationOutbox: (limit?: number) => ctx.processNotificationOutbox(limit),
      cleanupExpiredUploads,
      runBillingCycleForOrg,
    },
  };
}
