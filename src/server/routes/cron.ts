import { Router } from 'express';
import { ne } from 'drizzle-orm';
import { db, schema } from '../../db/index.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import { verifyCronSecret } from '../../lib/security.ts';
import { runBillingCycleForOrg } from '../billingEngine.ts';
import { expirePendingInvitations } from '../invitations.ts';
import { enqueueRentReminders, processNotificationOutbox } from '../notifications.ts';
import { expireOrganizationTrials, reconcileExpiredPastDueOrganizations, sendUpcomingSubscriptionRenewalReminders } from '../subscriptions.ts';
import { cleanupExpiredUploads, type CleanupExpiredUploadsResult } from './files.ts';
import { recordAuditTx } from '../audit.ts';
import { autoConfirmExpiredPendingPayments } from '../paymentConfirmation.ts';
import { logServerError } from '../safeLogger.ts';

export interface CronRouterDeps {
  verifySecret?: (authHeader: string | undefined) => boolean;
  cleanupUploads?: () => Promise<Partial<CleanupExpiredUploadsResult> & { cleanedCount: number }>;
  expireInvitations?: () => Promise<number>;
  runDailyBilling?: typeof runBillingCycleForOrg;
  enqueueReminders?: typeof enqueueRentReminders;
  processOutbox?: typeof processNotificationOutbox;
  expireTrials?: typeof expireOrganizationTrials;
  reconcileGraceExpiry?: typeof reconcileExpiredPastDueOrganizations;
  sendRenewalReminders?: () => Promise<number>;
  autoConfirmPayments?: () => Promise<number>;
}

function getTodayISTYMD(): { asOfDate: string; year: number; month: number } {
  const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const year = nowIst.getUTCFullYear();
  const month = nowIst.getUTCMonth() + 1;
  const day = nowIst.getUTCDate();
  return {
    asOfDate: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    year,
    month,
  };
}

export function createCronRouter(deps: CronRouterDeps = {}): Router {
  const router = Router();
  const verifySecret = deps.verifySecret ?? verifyCronSecret;
  const cleanupUploads = deps.cleanupUploads ?? (() => cleanupExpiredUploads());
  const expireInvitations = deps.expireInvitations ?? expirePendingInvitations;
  const runDailyBilling = deps.runDailyBilling ?? runBillingCycleForOrg;
  const enqueueReminders = deps.enqueueReminders ?? enqueueRentReminders;
  const processOutbox = deps.processOutbox ?? processNotificationOutbox;
  const expireTrials = deps.expireTrials ?? expireOrganizationTrials;
  const reconcileGraceExpiry = deps.reconcileGraceExpiry ?? reconcileExpiredPastDueOrganizations;
  const sendRenewalReminders =
    deps.sendRenewalReminders ??
    (deps.expireTrials || deps.reconcileGraceExpiry
      ? async () => 0
      : () => sendUpcomingSubscriptionRenewalReminders());
  const autoConfirmPayments =
    deps.autoConfirmPayments ?? (() => autoConfirmExpiredPendingPayments());

  router.post('/expire-invitations', async (req, res) => {
    try {
      if (!verifySecret(req.headers.authorization)) {
        return res.status(401).json({ error: 'Unauthorized cron invocation' });
      }

      const expiredCount = await expireInvitations();
      return res.json({ ok: true, expiredCount });
    } catch (err) {
      logServerError('cron.expire_invitations_failed', err, { req, res });
      return res.status(500).json({ error: 'Invitation expiration failed' });
    }
  });

  router.post('/cleanup-uploads', async (req, res) => {
    try {
      if (!verifySecret(req.headers.authorization)) {
        return res.status(401).json({ error: 'Unauthorized cron invocation' });
      }

      const cleanupResult = await cleanupUploads();
      return res.json({
        ok: true,
        cleanedCount: cleanupResult.cleanedCount,
        pendingRetryCount: cleanupResult.pendingRetryCount ?? 0,
        stuckCount: cleanupResult.stuckCount ?? 0,
        unknownLocationCount: cleanupResult.unknownLocationCount ?? 0,
        locationMismatchCount: cleanupResult.locationMismatchCount ?? 0,
        providerUnavailableCount: cleanupResult.providerUnavailableCount ?? 0,
      });
    } catch (err) {
      logServerError('cron.cleanup_uploads_failed', err, { req, res });
      return res.status(500).json({ error: 'Upload cleanup failed' });
    }
  });

  router.post('/process-outbox', async (req, res) => {
    try {
      if (!verifySecret(req.headers.authorization)) {
        return res.status(401).json({ error: 'Unauthorized cron invocation' });
      }
      const rawLimit = Number(req.body?.limit);
      const limit = Number.isSafeInteger(rawLimit) && rawLimit > 0 ? Math.min(100, rawLimit) : 50;
      const notificationDelivery = await processOutbox(undefined, new Date(), limit);
      return res.json({ ok: true, notificationDelivery });
    } catch (err) {
      logServerError('cron.process_outbox_failed', err, { req, res });
      return res.status(500).json({ error: 'Notification outbox processing failed' });
    }
  });

  router.post('/reconcile-subscriptions', async (req, res) => {
    try {
      if (!verifySecret(req.headers.authorization)) {
        return res.status(401).json({ error: 'Unauthorized cron invocation' });
      }
      const now = new Date();
      const trialsExpired = await expireTrials(now);
      const gracePeriodsReconciled = await reconcileGraceExpiry(now);
      const renewalRemindersQueued = await sendRenewalReminders();
      return res.json({ ok: true, trialsExpired, gracePeriodsReconciled, renewalRemindersQueued });
    } catch (err) {
      logServerError('cron.reconcile_subscriptions_failed', err, { req, res });
      return res.status(500).json({ error: 'Subscription reconciliation failed' });
    }
  });

  router.post('/auto-confirm-payments', async (req, res) => {
    try {
      if (!verifySecret(req.headers.authorization)) {
        return res.status(401).json({ error: 'Unauthorized cron invocation' });
      }
      const autoConfirmedCount = await autoConfirmPayments();
      return res.json({ ok: true, autoConfirmedCount });
    } catch (err) {
      logServerError('cron.auto_confirm_payments_failed', err, { req, res });
      return res.status(500).json({ error: 'Auto-confirm sweep failed' });
    }
  });

  router.post('/daily-billing', async (req, res) => {
    try {
      if (!verifySecret(req.headers.authorization)) {
        return res.status(401).json({ error: 'Unauthorized cron invocation' });
      }

      const fallback = getTodayISTYMD();
      const rawDate = typeof req.body?.asOfDate === 'string' ? req.body.asOfDate.trim() : '';
      const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rawDate);
      const asOfDate = dateMatch ? rawDate : fallback.asOfDate;
      const year = dateMatch ? Number(dateMatch[1]) : fallback.year;
      const month = dateMatch ? Number(dateMatch[2]) : fallback.month;

      const orgs = await db
        .select()
        .from(schema.organizations)
        .where(ne(schema.organizations.slug, PLATFORM_ORG_SLUG));
      let invoicesCreated = 0;
      let overdueUpdated = 0;
      let orgErrorsCount = 0;

      for (const org of orgs) {
        try {
          const result = await runDailyBilling({
            org,
            year,
            month,
            asOfDate,
            applyLateFees: true,
            respectBillingDay: true,
          });
          invoicesCreated += result.createdCount;
          overdueUpdated += result.updatedOverdueCount;

          if (result.createdCount > 0 || result.updatedOverdueCount > 0) {
            await recordAuditTx(db, {
              organizationId: org.id,
              actorUserId: null,
              actorName: 'Automated Billing Cron',
              actorRole: 'SYSTEM',
              action: 'CRON_DAILY_BILLING',
              module: 'RENT',
              eventCategory: 'SYSTEM',
              entityType: 'INVOICE_BATCH',
              entityId: asOfDate,
              idempotencyKey: `cron-billing:${org.id}:${asOfDate}:${result.createdCount}:${result.updatedOverdueCount}`,
              metadata: {
                createdCount: result.createdCount,
                updatedOverdueCount: result.updatedOverdueCount,
                asOfDate,
              },
            });
          }
        } catch (orgErr) {
          orgErrorsCount += 1;
          logServerError('cron.daily_billing_org_failed', orgErr, {
            req,
            res,
            organizationId: org.id,
          });
        }
      }

      const remindersQueued = await enqueueReminders(asOfDate);
      const notificationDelivery = await processOutbox();
      const trialsExpired = await expireTrials();
      const gracePeriodsReconciled = await reconcileGraceExpiry();
      const renewalRemindersQueued = await sendRenewalReminders();
      const autoConfirmedPayments = await autoConfirmPayments();
      const uploadCleanup = await cleanupUploads();

      return res.json({
        ok: orgErrorsCount === 0,
        asOfDate,
        orgsProcessed: orgs.length,
        orgErrorsCount,
        invoicesCreated,
        overdueUpdated,
        remindersQueued,
        notificationDelivery,
        trialsExpired,
        gracePeriodsReconciled,
        renewalRemindersQueued,
        autoConfirmedPayments,
        uploadsCleaned: uploadCleanup.cleanedCount,
        uploadCleanup: {
          cleanedCount: uploadCleanup.cleanedCount,
          pendingRetryCount: uploadCleanup.pendingRetryCount ?? 0,
          stuckCount: uploadCleanup.stuckCount ?? 0,
          unknownLocationCount: uploadCleanup.unknownLocationCount ?? 0,
          locationMismatchCount: uploadCleanup.locationMismatchCount ?? 0,
          providerUnavailableCount: uploadCleanup.providerUnavailableCount ?? 0,
        },
      });
    } catch (err) {
      logServerError('cron.daily_billing_failed', err, { req, res });
      return res.status(500).json({ error: 'Cron billing run failed' });
    }
  });

  return router;
}

export const cronRouter = createCronRouter();
