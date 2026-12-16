import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { logServerError } from '../safeLogger.ts';

export type WhatsAppDeliveryStatus = 'sent' | 'delivered' | 'read' | 'failed';

export interface WhatsAppStatusUpdate {
  messageId: string;
  organizationId?: number | null;
  status: WhatsAppDeliveryStatus;
  occurredAt: Date;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface WhatsAppOptOutEvent {
  messageId: string | null;
  organizationId?: number | null;
  from: string;
  keyword: string;
  occurredAt: Date;
}

export interface WhatsAppAccountStatusEvent {
  field: 'phone_number_quality_update' | 'phone_number_name_update' | 'account_update';
  wabaId?: string | null;
  phoneNumberId?: string | null;
  displayPhoneNumber?: string | null;
  qualityRating?: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
  verifiedName?: string | null;
  status?: 'CONNECTED' | 'DISCONNECTED' | 'RESTRICTED' | 'ERROR';
}

export interface WhatsAppWebhookRepository {
  resolveOrganizationByPhoneNumberId?: (
    phoneNumberId: string
  ) => Promise<{ organizationId: number; phoneNumberId: string } | null>;
  applyStatusUpdate: (update: WhatsAppStatusUpdate) => Promise<WhatsAppStatusApplyResult>;
  applyOptOut?: (event: WhatsAppOptOutEvent) => Promise<{ updatedCount: number }>;
  applyAccountEvent?: (event: WhatsAppAccountStatusEvent) => Promise<void>;
}

export type WhatsAppStatusApplyResult =
  | 'applied'
  | 'ignored'
  | 'not_found'
  | 'ambiguous'
  | 'retry';

export type WhatsAppWebhookEnvironment = Record<string, string | undefined>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function safeEqual(left: string, right: string): boolean {
  const leftDigest = createHash('sha256').update(left).digest();
  const rightDigest = createHash('sha256').update(right).digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

export function verifyWhatsAppWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret: string
): boolean {
  if (!/^sha256=[a-f0-9]{64}$/i.test(signatureHeader ?? '')) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return safeEqual(signatureHeader!.slice('sha256='.length).toLowerCase(), expected);
}

export function verifyWhatsAppWebhookChallenge(
  mode: string | undefined,
  token: string | undefined,
  expectedToken: string
): boolean {
  return mode === 'subscribe' && token !== undefined && safeEqual(token, expectedToken);
}

const WHATSAPP_OPT_OUT_KEYWORDS = new Set([
  'STOP',
  'STOPALL',
  'UNSUBSCRIBE',
  'CANCEL',
  'END',
  'QUIT',
  'OPTOUT',
  'OPT OUT',
]);

export function isWhatsAppOptOutText(text: string | null | undefined): string | null {
  if (!text) return null;
  const normalized = text
    .trim()
    .toUpperCase()
    .replace(/[!.,?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return WHATSAPP_OPT_OUT_KEYWORDS.has(normalized) ? normalized : null;
}

function extractInboundMessageTextCandidates(msg: Record<string, unknown>): string[] {
  const candidates: string[] = [];
  const textBody = asString(asRecord(msg.text)?.body);
  if (textBody) candidates.push(textBody);
  const button = asRecord(msg.button);
  const buttonText = asString(button?.text);
  if (buttonText) candidates.push(buttonText);
  const buttonPayload = asString(button?.payload);
  if (buttonPayload) candidates.push(buttonPayload);
  const buttonReply = asRecord(asRecord(msg.interactive)?.button_reply);
  const replyTitle = asString(buttonReply?.title);
  if (replyTitle) candidates.push(replyTitle);
  const replyId = asString(buttonReply?.id);
  if (replyId) candidates.push(replyId);
  return candidates;
}

function normalizeQuality(raw: string | null): WhatsAppAccountStatusEvent['qualityRating'] | undefined {
  if (!raw) return undefined;
  const u = raw.trim().toUpperCase();
  if (u === 'GREEN' || u === 'YELLOW' || u === 'RED') return u;
  return 'UNKNOWN';
}

function parseAccountChange(
  field: string,
  value: Record<string, unknown> | null,
  wabaId: string | null
): WhatsAppAccountStatusEvent | null {
  if (!value) return null;
  if (field === 'phone_number_quality_update') {
    const qualityRating = normalizeQuality(asString(value.current_limit) ?? asString(value.event) ?? asString(value.quality_rating));
    const displayPhoneNumber = asString(value.display_phone_number);
    return {
      field,
      wabaId,
      displayPhoneNumber,
      qualityRating: qualityRating ?? 'UNKNOWN',
    };
  }
  if (field === 'phone_number_name_update') {
    const decision = asString(value.decision)?.toUpperCase();
    const verifiedName = decision === 'APPROVED' ? asString(value.requested_verified_name) : null;
    const displayPhoneNumber = asString(value.display_phone_number);
    return {
      field,
      wabaId,
      displayPhoneNumber,
      ...(verifiedName ? { verifiedName } : {}),
    };
  }
  if (field === 'account_update') {
    const event = asString(value.event)?.toUpperCase();
    let status: WhatsAppAccountStatusEvent['status'];
    if (event === 'DISABLED_UPDATE' || event === 'ACCOUNT_VIOLATION' || event === 'PARTNER_REMOVED') {
      status = event === 'PARTNER_REMOVED' ? 'DISCONNECTED' : 'RESTRICTED';
    } else if (event === 'VERIFIED_ACCOUNT') {
      status = 'CONNECTED';
    }
    return status ? { field, wabaId, status } : null;
  }
  return null;
}

async function parseWhatsAppWebhookPayload(
  payload: unknown,
  options: {
    platformPhoneNumberId?: string;
    resolveOrganizationByPhoneNumberId?: WhatsAppWebhookRepository['resolveOrganizationByPhoneNumberId'];
  }
): Promise<
  | {
      status: 'ok';
      statusUpdates: WhatsAppStatusUpdate[];
      optOuts: WhatsAppOptOutEvent[];
      accountEvents: WhatsAppAccountStatusEvent[];
    }
  | { status: 'invalid' }
> {
  const root = asRecord(payload);
  if (root?.object !== 'whatsapp_business_account' || !Array.isArray(root.entry)) {
    return { status: 'invalid' };
  }

  const statusUpdates: WhatsAppStatusUpdate[] = [];
  const optOuts: WhatsAppOptOutEvent[] = [];
  const accountEvents: WhatsAppAccountStatusEvent[] = [];

  for (const entryValue of root.entry) {
    const entry = asRecord(entryValue);
    if (!Array.isArray(entry?.changes)) return { status: 'invalid' };
    const entryWabaId = asString(entry.id);

    for (const changeValue of entry.changes) {
      const change = asRecord(changeValue);
      const field = asString(change?.field);
      const value = asRecord(change?.value);

      if (
        field === 'phone_number_quality_update' ||
        field === 'phone_number_name_update' ||
        field === 'account_update'
      ) {
        const accountEvent = parseAccountChange(field, value, entryWabaId);
        if (accountEvent) accountEvents.push(accountEvent);
        continue;
      }

      if (field !== 'messages') continue;
      const metadata = asRecord(value?.metadata);
      const incomingPhoneNumberId = asString(metadata?.phone_number_id);
      if (!incomingPhoneNumberId) return { status: 'invalid' };

      let resolvedOrganizationId: number | null = null;
      if (options.resolveOrganizationByPhoneNumberId) {
        const orgMatch = await options.resolveOrganizationByPhoneNumberId(incomingPhoneNumberId);
        if (orgMatch) {
          resolvedOrganizationId = orgMatch.organizationId;
        } else if (
          options.platformPhoneNumberId &&
          incomingPhoneNumberId === options.platformPhoneNumberId
        ) {
          resolvedOrganizationId = null;
        } else {
          // Unknown/unmapped phone_number_id on multi-tenant webhook: ignore safely without mutating any org.
          continue;
        }
      } else {
        if (!options.platformPhoneNumberId || incomingPhoneNumberId !== options.platformPhoneNumberId) {
          return { status: 'invalid' };
        }
      }

      if (value?.statuses !== undefined) {
        if (!Array.isArray(value.statuses)) return { status: 'invalid' };
        for (const statusValue of value.statuses) {
          const status = asRecord(statusValue);
          const messageId = asString(status?.id);
          const statusName = asString(status?.status);
          const timestamp = asString(status?.timestamp);
          if (
            !messageId ||
            !timestamp ||
            (statusName !== 'sent' &&
              statusName !== 'delivered' &&
              statusName !== 'read' &&
              statusName !== 'failed') ||
            !/^\d+$/.test(timestamp)
          ) {
            return { status: 'invalid' };
          }
          const occurredAt = new Date(Number(timestamp) * 1000);
          if (!Number.isFinite(occurredAt.getTime())) return { status: 'invalid' };

          let errorCode: string | null = null;
          let errorMessage: string | null = null;
          if (statusName === 'failed' && Array.isArray(status?.errors) && status.errors.length > 0) {
            const firstErr = asRecord(status.errors[0]);
            const rawCode = firstErr?.code;
            if (rawCode !== undefined && rawCode !== null) {
              errorCode = String(rawCode).trim() || null;
            }
            errorMessage =
              asString(firstErr?.message) ??
              asString(firstErr?.title) ??
              null;
            if (errorMessage) errorMessage = errorMessage.slice(0, 240);
          }

          statusUpdates.push({
            messageId,
            ...(resolvedOrganizationId !== null ? { organizationId: resolvedOrganizationId } : {}),
            status: statusName,
            occurredAt,
            ...(errorCode !== null ? { errorCode } : {}),
            ...(errorMessage !== null ? { errorMessage } : {}),
          });
        }
      }

      if (value?.messages !== undefined) {
        if (!Array.isArray(value.messages)) return { status: 'invalid' };
        for (const msgValue of value.messages) {
          const msg = asRecord(msgValue);
          if (!msg) return { status: 'invalid' };
          const from = asString(msg.from);
          if (!from) return { status: 'invalid' };

          const timestamp = asString(msg.timestamp);
          let occurredAt = new Date();
          if (timestamp !== null) {
            if (!/^\d+$/.test(timestamp)) return { status: 'invalid' };
            occurredAt = new Date(Number(timestamp) * 1000);
            if (!Number.isFinite(occurredAt.getTime())) return { status: 'invalid' };
          }

          const candidates = extractInboundMessageTextCandidates(msg);
          for (const candidate of candidates) {
            const keyword = isWhatsAppOptOutText(candidate);
            if (keyword) {
              optOuts.push({
                messageId: asString(msg.id),
                ...(resolvedOrganizationId !== null ? { organizationId: resolvedOrganizationId } : {}),
                from,
                keyword,
                occurredAt,
              });
              break;
            }
          }
        }
      }
    }
  }
  return { status: 'ok', statusUpdates, optOuts, accountEvents };
}

function getSingleQueryValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function createWhatsAppWebhookRouter(
  repository: WhatsAppWebhookRepository,
  environment: WhatsAppWebhookEnvironment = process.env
) {
  const router = express.Router();

  router.get('/', (req: Request, res: Response) => {
    const expectedToken =
      environment.META_WEBHOOK_VERIFY_TOKEN?.trim() ||
      environment.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim() ||
      environment.WHATSAPP_VERIFY_TOKEN?.trim();
    if (!expectedToken) return res.sendStatus(503);
    const mode = getSingleQueryValue(req.query['hub.mode']);
    const token = getSingleQueryValue(req.query['hub.verify_token']);
    const challenge = getSingleQueryValue(req.query['hub.challenge']);
    if (verifyWhatsAppWebhookChallenge(mode, token, expectedToken) && challenge) {
      return res.status(200).type('text/plain').send(challenge);
    }
    return res.sendStatus(403);
  });

  router.post('/', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
    const appSecret =
      environment.META_APP_SECRET?.trim() || environment.WHATSAPP_APP_SECRET?.trim();
    const platformPhoneNumberId = environment.WHATSAPP_PHONE_NUMBER_ID?.trim();
    const supportsMultiTenantRouting = Boolean(repository.resolveOrganizationByPhoneNumberId);

    if (!appSecret || (!supportsMultiTenantRouting && !platformPhoneNumberId)) {
      return res.sendStatus(503);
    }
    if (!Buffer.isBuffer(req.body)) return res.sendStatus(400);

    const signature = req.header('x-hub-signature-256');
    if (!verifyWhatsAppWebhookSignature(req.body, signature, appSecret)) {
      return res.sendStatus(403);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(req.body.toString('utf8'));
    } catch {
      return res.sendStatus(400);
    }
    const parsed = await parseWhatsAppWebhookPayload(payload, {
      platformPhoneNumberId,
      resolveOrganizationByPhoneNumberId: repository.resolveOrganizationByPhoneNumberId,
    });
    if (parsed.status !== 'ok') return res.sendStatus(400);

    try {
      if (repository.applyAccountEvent) {
        for (const event of parsed.accountEvents) {
          await repository.applyAccountEvent(event);
        }
      }

      // Apply incoming opt-outs before checking statusUpdates so an uncorrelated status
      // in the same Meta batch never delays or blocks consent revocation.
      if (repository.applyOptOut) {
        for (const optOut of parsed.optOuts) {
          await repository.applyOptOut(optOut);
        }
      }
      for (const update of parsed.statusUpdates) {
        const result = await repository.applyStatusUpdate(update);
        if (result === 'not_found' || result === 'ambiguous' || result === 'retry') {
          logServerError('whatsapp.webhook_status_uncorrelated', undefined, {
            req,
            res,
            context: { outcome: result },
          });
          return res.sendStatus(503);
        }
      }
      return res.sendStatus(200);
    } catch (err) {
      logServerError('whatsapp.webhook_status_update_failed', err, { req, res });
      return res.sendStatus(500);
    }
  });

  return router;
}
