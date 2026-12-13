import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../../db/index.ts';
import { logServerError } from '../safeLogger.ts';

export type ResendDeliveryStatus = 'sent' | 'delivered' | 'opened' | 'failed';

export interface ResendStatusUpdate {
  emailId: string;
  status: ResendDeliveryStatus;
  occurredAt: Date;
  errorSummary?: string | null;
}

export type ResendStatusApplyResult = 'applied' | 'ignored' | 'not_found' | 'retry';

export interface ResendWebhookRepository {
  applyStatusUpdate: (update: ResendStatusUpdate) => Promise<ResendStatusApplyResult>;
}

const SVIX_TIMESTAMP_TOLERANCE_SECONDS = 300;

function safeEqualStrings(left: string, right: string): boolean {
  const leftDigest = createHash('sha256').update(left).digest();
  const rightDigest = createHash('sha256').update(right).digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

function decodeSvixSecret(secret: string): Buffer {
  const trimmed = secret.trim();
  if (trimmed.startsWith('whsec_')) {
    return Buffer.from(trimmed.slice('whsec_'.length), 'base64');
  }
  return Buffer.from(trimmed, 'utf8');
}

export function verifyResendWebhookSignature(input: {
  rawBody: Buffer;
  svixId: string | undefined;
  svixTimestamp: string | undefined;
  svixSignature: string | undefined;
  secret: string;
  nowMs?: number;
}): boolean {
  const id = input.svixId?.trim();
  const tsRaw = input.svixTimestamp?.trim();
  const sigHeader = input.svixSignature?.trim();
  if (!id || !tsRaw || !sigHeader || !/^\d+$/.test(tsRaw)) {
    return false;
  }

  const tsSeconds = Number(tsRaw);
  const nowSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000);
  if (!Number.isSafeInteger(tsSeconds) || Math.abs(nowSeconds - tsSeconds) > SVIX_TIMESTAMP_TOLERANCE_SECONDS) {
    return false;
  }

  const secretKey = decodeSvixSecret(input.secret);
  if (secretKey.length === 0) {
    return false;
  }

  const signedContent = `${id}.${tsRaw}.${input.rawBody.toString('utf8')}`;
  const expected = createHmac('sha256', secretKey).update(signedContent).digest('base64');

  const signatures = sigHeader
    .split(/\s+/)
    .map((entry) => entry.trim())
    .filter(Boolean);

  for (const entry of signatures) {
    const commaIdx = entry.indexOf(',');
    if (commaIdx <= 0) continue;
    const version = entry.slice(0, commaIdx);
    const sigValue = entry.slice(commaIdx + 1);
    if (version !== 'v1' || !sigValue) continue;
    if (safeEqualStrings(sigValue, expected)) {
      return true;
    }
  }
  return false;
}

function mapResendEventType(type: unknown): ResendDeliveryStatus | null {
  switch (type) {
    case 'email.sent':
      return 'sent';
    case 'email.delivered':
      return 'delivered';
    case 'email.opened':
      return 'opened';
    case 'email.bounced':
    case 'email.complained':
    case 'email.failed':
      return 'failed';
    default:
      return null;
  }
}

function getResendRank(status: string): number | null {
  switch (status) {
    case 'UNKNOWN':
      return 0;
    case 'SENT':
      return 1;
    case 'FAILED':
      return 2;
    case 'DELIVERED':
      return 3;
    case 'READ':
      return 4;
    default:
      return null;
  }
}

function getTargetOutboxStatus(status: ResendDeliveryStatus): 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' {
  switch (status) {
    case 'sent':
      return 'SENT';
    case 'delivered':
      return 'DELIVERED';
    case 'opened':
      return 'READ';
    case 'failed':
      return 'FAILED';
  }
}

function getAllowedStatusesForTarget(status: ResendDeliveryStatus): string[] {
  switch (status) {
    case 'sent':
      return ['UNKNOWN', 'SENT'];
    case 'failed':
      return ['UNKNOWN', 'SENT', 'FAILED'];
    case 'delivered':
      return ['UNKNOWN', 'SENT', 'FAILED', 'DELIVERED'];
    case 'opened':
      return ['UNKNOWN', 'SENT', 'DELIVERED', 'FAILED', 'READ'];
  }
}

function extractResendStatusUpdate(payload: unknown): ResendStatusUpdate | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const record = payload as Record<string, unknown>;
  const status = mapResendEventType(record.type);
  if (!status) return null;

  const data =
    typeof record.data === 'object' && record.data !== null
      ? (record.data as Record<string, unknown>)
      : null;
  const emailId =
    data && typeof data.email_id === 'string' && data.email_id.trim().length > 0
      ? data.email_id.trim()
      : null;
  if (!emailId) return null;

  const occurredAtRaw = typeof record.created_at === 'string' ? Date.parse(record.created_at) : NaN;
  const occurredAt = Number.isFinite(occurredAtRaw) ? new Date(occurredAtRaw) : new Date();

  let errorSummary: string | null = null;
  if (status === 'failed') {
    const reason =
      (data && typeof data.bounce === 'object' && data.bounce !== null && typeof (data.bounce as Record<string, unknown>).message === 'string'
        ? String((data.bounce as Record<string, unknown>).message)
        : null) ?? String(record.type);
    errorSummary = reason.slice(0, 240);
  }

  return {
    emailId,
    status,
    occurredAt,
    errorSummary,
  };
}

export function createDatabaseResendWebhookRepository(
  database: Pick<typeof db, 'select' | 'update'> = db
): ResendWebhookRepository {
  return {
    applyStatusUpdate: async (update) => {
      const targetStatus = getTargetOutboxStatus(update.status);
      const targetRank = getResendRank(targetStatus)!;
      const allowed = getAllowedStatusesForTarget(update.status);

      const rows = await database
        .select({
          id: schema.notificationOutbox.id,
          organizationId: schema.notificationOutbox.organizationId,
          status: schema.notificationOutbox.status,
          providerStatusAt: schema.notificationOutbox.providerStatusAt,
        })
        .from(schema.notificationOutbox)
        .where(
          and(
            eq(schema.notificationOutbox.channel, 'EMAIL'),
            eq(schema.notificationOutbox.providerMessageId, update.emailId)
          )
        )
        .limit(2);

      if (rows.length === 0) return 'not_found';
      const current = rows[0]!;
      const currentRank = getResendRank(current.status);
      if (currentRank === null || targetRank < currentRank) {
        return 'ignored';
      }
      if (
        current.providerStatusAt &&
        update.occurredAt.getTime() < current.providerStatusAt.getTime()
      ) {
        return 'ignored';
      }

      const patch: Partial<typeof schema.notificationOutbox.$inferInsert> = {
        status: targetStatus,
        providerStatusAt: update.occurredAt,
        updatedAt: new Date(),
        ...(targetStatus === 'DELIVERED' ? { deliveredAt: update.occurredAt, lastError: null } : {}),
        ...(targetStatus === 'READ' ? { readAt: update.occurredAt, lastError: null } : {}),
        ...(targetStatus === 'FAILED' ? { lastError: update.errorSummary ?? 'Resend delivery failed' } : {}),
      };

      const updated = await database
        .update(schema.notificationOutbox)
        .set(patch)
        .where(
          and(
            eq(schema.notificationOutbox.id, current.id),
            eq(schema.notificationOutbox.organizationId, current.organizationId),
            eq(schema.notificationOutbox.channel, 'EMAIL'),
            eq(schema.notificationOutbox.providerMessageId, update.emailId),
            inArray(schema.notificationOutbox.status, allowed)
          )
        )
        .returning({ id: schema.notificationOutbox.id });

      return updated.length > 0 ? 'applied' : 'ignored';
    },
  };
}

export function createResendWebhookRouter(
  repository: ResendWebhookRepository = createDatabaseResendWebhookRepository(),
  env: NodeJS.ProcessEnv = process.env
): Router {
  const router = express.Router();

  router.post(
    '/',
    express.raw({ type: 'application/json', limit: '256kb' }),
    async (req: Request, res: Response) => {
      try {
        const secret = env.RESEND_WEBHOOK_SECRET?.trim();
        if (!secret) {
          return res.status(503).json({ error: 'Resend webhook verification is not configured.' });
        }

        const rawBody = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}), 'utf8');

        const verified = verifyResendWebhookSignature({
          rawBody,
          svixId: req.header('svix-id'),
          svixTimestamp: req.header('svix-timestamp'),
          svixSignature: req.header('svix-signature'),
          secret,
        });
        if (!verified) {
          return res.status(401).json({ error: 'Invalid Resend webhook signature.' });
        }

        let payload: unknown;
        try {
          payload = JSON.parse(rawBody.toString('utf8'));
        } catch {
          return res.status(400).json({ error: 'Malformed JSON payload.' });
        }

        const update = extractResendStatusUpdate(payload);
        if (!update) {
          return res.status(200).json({ ok: true, ignored: true });
        }

        const result = await repository.applyStatusUpdate(update);
        if (result === 'retry') {
          return res.status(503).json({ error: 'Webhook processing temporarily unavailable.' });
        }

        return res.status(200).json({ ok: true, status: result });
      } catch (err) {
        logServerError('resend_webhook.processing_failed', err, { req, res });
        return res.status(500).json({ error: 'Failed to process Resend webhook.' });
      }
    }
  );

  return router;
}
