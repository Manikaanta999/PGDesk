import { type RequestHandler, Router } from 'express';
import { and, asc, desc, eq } from 'drizzle-orm';
import { db, schema } from '../../db/index.ts';
import { AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { confirmRentReminderCampaign, NotificationCampaignError, previewRentReminderCampaign } from '../notificationCampaignService.ts';
import { processNotificationOutbox } from '../notifications.ts';
import { logServerError } from '../safeLogger.ts';

export interface NotificationCampaignRouterDeps {
  database?: typeof db;
  authenticate?: RequestHandler;
  processOutbox?: typeof processNotificationOutbox;
}

export function createNotificationCampaignRouter(deps: NotificationCampaignRouterDeps = {}) {
  const router = Router();
  const database = deps.database ?? db;
  const authenticate = deps.authenticate ?? requireAuth;
  const processOutbox = deps.processOutbox ?? processNotificationOutbox;

  router.use(authenticate, requireRole('OWNER'));

  router.get('/', async (req: AuthRequest, res) => {
    const organizationId = req.user!.organizationId;
    const [campaigns, wallet] = await Promise.all([
      database
        .select({
          id: schema.notificationCampaigns.id,
          channel: schema.notificationCampaigns.channel,
          status: schema.notificationCampaigns.status,
          recipientCount: schema.notificationCampaigns.recipientCount,
          includedCount: schema.notificationCampaigns.includedCount,
          customerChargePaise: schema.notificationCampaigns.customerChargePaise,
          providerCostPaise: schema.notificationCampaigns.providerCostPaise,
          capturedChargePaise: schema.notificationCampaigns.capturedChargePaise,
          releasedChargePaise: schema.notificationCampaigns.releasedChargePaise,
          createdAt: schema.notificationCampaigns.createdAt,
          updatedAt: schema.notificationCampaigns.updatedAt,
        })
        .from(schema.notificationCampaigns)
        .where(eq(schema.notificationCampaigns.organizationId, organizationId))
        .orderBy(desc(schema.notificationCampaigns.createdAt))
        .limit(50),
      database
        .select({
          balancePaise: schema.ownerWallets.balancePaise,
          reservedBalancePaise: schema.ownerWallets.reservedBalancePaise,
        })
        .from(schema.ownerWallets)
        .where(eq(schema.ownerWallets.organizationId, organizationId))
        .limit(1),
    ]);
    const available = (wallet[0]?.balancePaise ?? 0n) - (wallet[0]?.reservedBalancePaise ?? 0n);
    return res.json({
      campaigns: campaigns.map((row) => ({
        ...row,
        customerChargePaise: String(row.customerChargePaise),
        providerCostPaise: String(row.providerCostPaise),
        capturedChargePaise: String(row.capturedChargePaise),
        releasedChargePaise: String(row.releasedChargePaise),
      })),
      availableBalancePaise: String(available),
    });
  });

  router.get('/:id/recipients', async (req: AuthRequest, res) => {
    const campaignId = Number(req.params.id);
    if (!Number.isSafeInteger(campaignId) || campaignId < 1) {
      return res.status(400).json({ error: 'Invalid campaign ID.' });
    }
    const organizationId = req.user!.organizationId;
    try {
      const [campaign] = await database
        .select({
          id: schema.notificationCampaigns.id,
          channel: schema.notificationCampaigns.channel,
          status: schema.notificationCampaigns.status,
          recipientCount: schema.notificationCampaigns.recipientCount,
          includedCount: schema.notificationCampaigns.includedCount,
          customerChargePaise: schema.notificationCampaigns.customerChargePaise,
          providerCostPaise: schema.notificationCampaigns.providerCostPaise,
          capturedChargePaise: schema.notificationCampaigns.capturedChargePaise,
          releasedChargePaise: schema.notificationCampaigns.releasedChargePaise,
          createdAt: schema.notificationCampaigns.createdAt,
          updatedAt: schema.notificationCampaigns.updatedAt,
        })
        .from(schema.notificationCampaigns)
        .where(
          and(
            eq(schema.notificationCampaigns.id, campaignId),
            eq(schema.notificationCampaigns.organizationId, organizationId)
          )
        )
        .limit(1);

      if (!campaign) {
        return res.status(404).json({ error: 'Notification campaign not found.' });
      }

      const rows = await database
        .select({
          id: schema.notificationCampaignRecipients.id,
          tenantId: schema.notificationCampaignRecipients.tenantId,
          tenantName: schema.tenants.name,
          invoiceId: schema.notificationCampaignRecipients.invoiceId,
          invoiceNumber: schema.invoices.invoiceNumber,
          channel: schema.notificationCampaignRecipients.channel,
          fundingSource: schema.notificationCampaignRecipients.fundingSource,
          customerChargePaise: schema.notificationCampaignRecipients.customerChargePaise,
          providerCostPaise: schema.notificationCampaignRecipients.providerCostPaise,
          outboxId: schema.notificationCampaignRecipients.outboxId,
          status: schema.notificationCampaignRecipients.status,
          updatedAt: schema.notificationCampaignRecipients.updatedAt,
          outboxStatus: schema.notificationOutbox.status,
          attemptCount: schema.notificationOutbox.attemptCount,
          deliveredAt: schema.notificationOutbox.deliveredAt,
          readAt: schema.notificationOutbox.readAt,
          lastError: schema.notificationOutbox.lastError,
          outboxUpdatedAt: schema.notificationOutbox.updatedAt,
        })
        .from(schema.notificationCampaignRecipients)
        .leftJoin(schema.tenants, eq(schema.notificationCampaignRecipients.tenantId, schema.tenants.id))
        .leftJoin(schema.invoices, eq(schema.notificationCampaignRecipients.invoiceId, schema.invoices.id))
        .leftJoin(
          schema.notificationOutbox,
          eq(schema.notificationCampaignRecipients.outboxId, schema.notificationOutbox.id)
        )
        .where(eq(schema.notificationCampaignRecipients.campaignId, campaign.id))
        .orderBy(asc(schema.notificationCampaignRecipients.id));

      return res.json({
        campaign: {
          ...campaign,
          customerChargePaise: String(campaign.customerChargePaise),
          providerCostPaise: String(campaign.providerCostPaise),
          capturedChargePaise: String(campaign.capturedChargePaise),
          releasedChargePaise: String(campaign.releasedChargePaise),
        },
        recipients: rows.map((row) => {
          const deliveryStatus = row.outboxStatus ?? row.status;
          const isSkipped = deliveryStatus === 'SKIPPED' || row.status === 'SKIPPED';
          return {
            id: row.id,
            tenantId: row.tenantId,
            tenantName: row.tenantName ?? 'Resident',
            invoiceId: row.invoiceId,
            invoiceNumber: row.invoiceNumber ?? null,
            channel: row.channel,
            fundingSource: row.fundingSource,
            customerChargePaise: String(row.customerChargePaise),
            providerCostPaise: String(row.providerCostPaise),
            outboxId: row.outboxId ?? null,
            status: row.status,
            deliveryStatus,
            attemptCount: row.attemptCount ?? 0,
            deliveredAt: row.deliveredAt ?? null,
            readAt: row.readAt ?? null,
            skipReason: isSkipped ? (row.lastError ?? 'Skipped before dispatch') : null,
            lastError: row.lastError ?? null,
            updatedAt: row.outboxUpdatedAt ?? row.updatedAt,
          };
        }),
      });
    } catch (error) {
      logServerError('notification_campaigns.recipients_failed', error, {
        req,
        res,
        actorId: req.user?.id,
        organizationId,
        context: { campaignId },
      });
      return res.status(500).json({ error: 'Campaign recipients could not be loaded.' });
    }
  });

  router.post('/rent-reminders/preview', async (req: AuthRequest, res) => {
    const channel = req.body?.channel;
    if (channel !== 'WHATSAPP') {
      return res.status(400).json({
        code: 'EMAIL_CATEGORY_NOT_ALLOWED',
        error:
          channel === 'EMAIL'
            ? 'Rent reminder campaigns are available via WhatsApp only. Email is reserved for authentication, invitations, and account security.'
            : 'Choose WhatsApp to preview rent reminder campaigns.',
      });
    }
    try {
      return res.status(201).json(
        await previewRentReminderCampaign({
          organizationId: req.user!.organizationId,
          actorUserId: req.user!.id,
          channel,
          idempotencyKey: req.header('idempotency-key') ?? '',
          now: new Date(),
        })
      );
    } catch (error) {
      if (error instanceof NotificationCampaignError) {
        return res.status(error.statusCode).json({ code: error.code, error: error.message });
      }
      logServerError('notification_campaigns.preview_failed', error, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Campaign preview could not be calculated.' });
    }
  });

  router.post('/rent-reminders/:id/confirm', async (req: AuthRequest, res) => {
    const campaignId = Number(req.params.id);
    if (!Number.isSafeInteger(campaignId) || campaignId < 1) {
      return res.status(400).json({ error: 'Invalid campaign ID.' });
    }
    const hash = typeof req.body?.recipientSnapshotHash === 'string' ? req.body.recipientSnapshotHash : '';
    if (!/^[a-f0-9]{64}$/.test(hash)) {
      return res.status(400).json({ error: 'A valid recipient snapshot confirmation is required.' });
    }
    try {
      const result = await confirmRentReminderCampaign({
        organizationId: req.user!.organizationId,
        actorUserId: req.user!.id,
        campaignId,
        recipientSnapshotHash: hash,
      });
      let dispatchSummary: {
        processedCount: number;
        sentCount: number;
        failedCount: number;
        skippedCount: number;
      } | null = null;
      if (!result.idempotentReplay && !deps.database) {
        try {
          const batchSize = Math.min(100, Math.max(10, result.campaign?.recipientCount ?? 50));
          dispatchSummary = await processOutbox(undefined, new Date(), batchSize);
        } catch (dispatchErr) {
          logServerError('notification_campaigns.confirm_dispatch_failed', dispatchErr, {
            req,
            actorId: req.user?.id,
            organizationId: req.user?.organizationId,
            context: { campaignId },
          });
        }
      }
      return res.status(result.idempotentReplay ? 200 : 202).json({
        campaign: {
          id: result.campaign?.id,
          status: result.campaign?.status,
          recipientCount: result.campaign?.recipientCount,
          customerChargePaise: String(result.campaign?.customerChargePaise ?? 0n),
          providerCostPaise: String(result.campaign?.providerCostPaise ?? 0n),
        },
        dispatchSummary,
        idempotentReplay: result.idempotentReplay,
      });
    } catch (error) {
      if (error instanceof NotificationCampaignError) {
        return res.status(error.statusCode).json({ code: error.code, error: error.message });
      }
      logServerError('notification_campaigns.confirm_failed', error, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
        context: { campaignId },
      });
      return res.status(500).json({ error: 'Campaign could not be confirmed.' });
    }
  });

  return router;
}

export const notificationCampaignRouter = createNotificationCampaignRouter();
