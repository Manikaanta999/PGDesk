import { isLocalAuthTestMode } from '../lib/authTestMode.ts';
import {
  type EmailDeliveryType,
  type EmailQuotaDbExecutor,
  finalizePlatformEmailSlot,
  hasQuotaDatabaseConfigured,
  PLATFORM_EMAIL_DAILY_LIMIT,
  reservePlatformEmailSlot,
} from './emailQuota.ts';
import { logServerError, logServerInfo, logServerWarn } from './safeLogger.ts';

export interface TransactionalEmailInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

const EMAIL_REQUEST_TIMEOUT_MS = 10_000;

class EmailRequestTimeoutError extends Error {
  constructor() {
    super('Email request timed out.');
    this.name = 'EmailRequestTimeoutError';
  }
}

type EmailProviderChannel = 'resend' | 'webhook';

type ProviderAttempt =
  | { kind: 'accepted'; messageId?: string }
  | { kind: 'rejected'; status: number; providerErrorName?: string; providerErrorMessage?: string }
  | { kind: 'retryable'; status: number; providerErrorName?: string; providerErrorMessage?: string }
  | {
      kind: 'ambiguous';
      reason: 'timeout' | 'network' | 'server' | 'malformed';
      status?: number;
      providerErrorName?: string;
      providerErrorMessage?: string;
    };

export type OutboxEmailResult =
  | { kind: 'accepted'; channel: EmailProviderChannel; messageId?: string }
  | { kind: 'unavailable'; channel: 'none' }
  | { kind: 'rejected'; channel: EmailProviderChannel; status: number; reason?: string }
  | { kind: 'retryable'; channel: EmailProviderChannel; status: number }
  | {
      kind: 'ambiguous';
      channel: EmailProviderChannel;
      reason: 'timeout' | 'network' | 'server' | 'malformed';
      status?: number;
    };

export interface OutboxEmailOptions {
  idempotencyKey?: string;
  emailType?: EmailDeliveryType;
  organizationId?: number | null;
  actorUserId?: number | null;
  enforceQuota?: boolean;
  quotaDatabase?: EmailQuotaDbExecutor;
}

export interface ResendDomainHealth {
  configured: boolean;
  fromAddress: string;
  fromDomain: string | null;
  apiReachable: boolean;
  domainVerified: boolean | null;
  domainStatus: 'VERIFIED' | 'PENDING' | 'NOT_FOUND' | 'UNCONFIGURED' | 'UNKNOWN';
  message: string;
}

export function isEmailDeliveryConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  if (isLocalAuthTestMode() || isLocalAuthTestMode(env)) return false;
  if (env.REQUIRE_EMAIL_VERIFICATION?.trim().toLowerCase() === 'false') {
    return false;
  }
  const hasResend = Boolean(env.RESEND_API_KEY && env.RESEND_API_KEY.trim().length > 0);
  const hasWebhook = Boolean(env.EMAIL_WEBHOOK_URL && env.EMAIL_WEBHOOK_URL.trim().length > 0);
  return hasResend || hasWebhook;
}

async function withEmailRequestTimeout<T>(
  request: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(new EmailRequestTimeoutError());
    }, EMAIL_REQUEST_TIMEOUT_MS);
  });

  try {
    return await Promise.race([
      Promise.resolve().then(() => request(controller.signal)),
      timeoutPromise,
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

function getResendMessageId(value: unknown): string | undefined {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('id' in value) ||
    typeof value.id !== 'string' ||
    value.id.trim().length === 0
  ) {
    return undefined;
  }
  return value.id;
}

function sanitizeProviderErrorText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 200) : undefined;
}

async function readProviderErrorDetails(
  response: Response
): Promise<{ providerErrorName?: string; providerErrorMessage?: string }> {
  try {
    const rawText = await response.text();
    if (!rawText) return {};
    try {
      const parsed = JSON.parse(rawText) as {
        name?: unknown;
        message?: unknown;
        error?: unknown;
      };
      const nestedError =
        typeof parsed?.error === 'object' && parsed.error !== null
          ? (parsed.error as { name?: unknown; message?: unknown })
          : null;
      const providerErrorName = sanitizeProviderErrorText(parsed?.name ?? nestedError?.name);
      const providerErrorMessage = sanitizeProviderErrorText(
        parsed?.message ??
          nestedError?.message ??
          (typeof parsed?.error === 'string' ? parsed.error : undefined)
      );
      if (providerErrorName || providerErrorMessage) {
        return {
          ...(providerErrorName ? { providerErrorName } : {}),
          ...(providerErrorMessage ? { providerErrorMessage } : {}),
        };
      }
    } catch {
      // Fall back to sanitized plain-text snippet
    }
    const fallback = sanitizeProviderErrorText(rawText);
    return fallback ? { providerErrorMessage: fallback } : {};
  } catch {
    return {};
  }
}

function classifyHttpFailure(
  status: number,
  details?: { providerErrorName?: string; providerErrorMessage?: string }
): ProviderAttempt {
  const extra = {
    ...(details?.providerErrorName ? { providerErrorName: details.providerErrorName } : {}),
    ...(details?.providerErrorMessage ? { providerErrorMessage: details.providerErrorMessage } : {}),
  };
  if (status === 429) return { kind: 'retryable', status, ...extra };
  if (status >= 400 && status < 500 && status !== 408 && status !== 409) {
    return { kind: 'rejected', status, ...extra };
  }
  return { kind: 'ambiguous', reason: 'server', status, ...extra };
}

async function sendWithResend(
  input: TransactionalEmailInput,
  resendKey: string,
  fromEmail: string,
  idempotencyKey?: string
): Promise<ProviderAttempt> {
  try {
    return await withEmailRequestTimeout(async (signal) => {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
          ...(idempotencyKey !== undefined ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [input.to],
          subject: input.subject,
          text: input.text,
          html: input.html,
        }),
        signal,
      });

      if (!response.ok) {
        const status = response.status;
        const details = await readProviderErrorDetails(response);
        return classifyHttpFailure(status, details);
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        return { kind: 'ambiguous', reason: 'malformed' };
      }
      const messageId = getResendMessageId(payload);
      return messageId
        ? { kind: 'accepted', messageId }
        : { kind: 'ambiguous', reason: 'malformed' };
    });
  } catch (error) {
    if (error instanceof EmailRequestTimeoutError) {
      return { kind: 'ambiguous', reason: 'timeout' };
    }
    return { kind: 'ambiguous', reason: 'network' };
  }
}

async function sendWithWebhook(
  input: TransactionalEmailInput,
  webhookUrl: string,
  fromEmail: string,
  idempotencyKey?: string
): Promise<ProviderAttempt> {
  try {
    return await withEmailRequestTimeout(async (signal) => {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idempotencyKey !== undefined ? { 'Idempotency-Key': idempotencyKey } : {}),
          ...(process.env.EMAIL_WEBHOOK_SECRET
            ? { Authorization: `Bearer ${process.env.EMAIL_WEBHOOK_SECRET.trim()}` }
            : {}),
        },
        body: JSON.stringify({
          from: fromEmail,
          to: input.to,
          subject: input.subject,
          text: input.text,
          html: input.html,
        }),
        signal,
      });
      if (!response.ok) {
        const details = await readProviderErrorDetails(response);
        return classifyHttpFailure(response.status, details);
      }
      await response.body?.cancel();
      return { kind: 'accepted' };
    });
  } catch (error) {
    if (error instanceof EmailRequestTimeoutError) {
      return { kind: 'ambiguous', reason: 'timeout' };
    }
    return { kind: 'ambiguous', reason: 'network' };
  }
}

function logProviderAttemptFailure(
  channel: EmailProviderChannel,
  attempt: Exclude<ProviderAttempt, { kind: 'accepted' }>
): void {
  const detailContext = {
    ...(attempt.providerErrorName ? { providerErrorName: attempt.providerErrorName } : {}),
    ...(attempt.providerErrorMessage ? { providerErrorMessage: attempt.providerErrorMessage } : {}),
  };
  if (attempt.kind === 'rejected') {
    logServerError('mailer.provider_rejected', undefined, {
      context: { channel, kind: attempt.kind, httpStatus: attempt.status, ...detailContext },
    });
  } else if (attempt.kind === 'retryable') {
    logServerError('mailer.provider_retryable', undefined, {
      context: { channel, kind: attempt.kind, httpStatus: attempt.status, ...detailContext },
    });
  } else {
    logServerError('mailer.provider_ambiguous', undefined, {
      context: {
        channel,
        kind: attempt.kind,
        reason: attempt.reason,
        httpStatus: attempt.status,
        ...detailContext,
      },
    });
  }
}

function toOutboxResult(
  channel: EmailProviderChannel,
  attempt: ProviderAttempt
): OutboxEmailResult {
  if (attempt.kind === 'accepted') {
    return {
      kind: 'accepted',
      channel,
      ...(attempt.messageId !== undefined ? { messageId: attempt.messageId } : {}),
    };
  }
  if (attempt.kind === 'rejected') {
    return { kind: 'rejected', channel, status: attempt.status };
  }
  if (attempt.kind === 'retryable') {
    return { kind: 'retryable', channel, status: attempt.status };
  }
  return {
    kind: 'ambiguous',
    channel,
    reason: attempt.reason,
    ...(attempt.status !== undefined ? { status: attempt.status } : {}),
  };
}

function logDeliveryUnavailable(): void {
  if (process.env.NODE_ENV !== 'production') {
    logServerInfo('mailer.delivery_unavailable');
  }
}

export function resolveEmailFromAddress(env: NodeJS.ProcessEnv = process.env): string {
  const emailFrom = env.EMAIL_FROM?.trim();
  if (emailFrom) {
    return emailFrom;
  }
  const resendFromEmail = env.RESEND_FROM_EMAIL?.trim();
  if (resendFromEmail) {
    const resendFromName = env.RESEND_FROM_NAME?.trim();
    return resendFromName ? `${resendFromName} <${resendFromEmail}>` : resendFromEmail;
  }
  return 'PGMantra <noreply@pgmantra.in>';
}

export function extractEmailDomain(address: string): string | null {
  const bracketMatch = /<([^>]+)>/.exec(address);
  const candidate = (bracketMatch ? bracketMatch[1] : address).trim().toLowerCase();
  const atIndex = candidate.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === candidate.length - 1) return null;
  return candidate.slice(atIndex + 1);
}

export async function checkResendDomainHealth(
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch
): Promise<ResendDomainHealth> {
  const fromAddress = resolveEmailFromAddress(env);
  const fromDomain = extractEmailDomain(fromAddress);
  const resendKey = env.RESEND_API_KEY?.trim() || '';
  if (!resendKey) {
    return {
      configured: false,
      fromAddress,
      fromDomain,
      apiReachable: false,
      domainVerified: null,
      domainStatus: 'UNCONFIGURED',
      message: 'RESEND_API_KEY is not configured.',
    };
  }
  if (isLocalAuthTestMode() || isLocalAuthTestMode(env)) {
    return {
      configured: true,
      fromAddress,
      fromDomain,
      apiReachable: false,
      domainVerified: null,
      domainStatus: 'UNKNOWN',
      message: 'Resend live API calls are disabled in local authentication test mode.',
    };
  }

  try {
    return await withEmailRequestTimeout(async (signal) => {
      const response = await fetchFn('https://api.resend.com/domains', {
        method: 'GET',
        headers: { Authorization: `Bearer ${resendKey}` },
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        return {
          configured: true,
          fromAddress,
          fromDomain,
          apiReachable: response.status !== 401 && response.status !== 403,
          domainVerified: null,
          domainStatus: 'UNKNOWN',
          message: `Resend API check returned HTTP ${response.status}.`,
        };
      }
      const payload = (await response.json()) as {
        data?: Array<{ name?: string; status?: string }>;
      };
      const domains = Array.isArray(payload?.data) ? payload.data : [];
      const matched = fromDomain
        ? domains.find(
            (d) =>
              typeof d.name === 'string' &&
              (d.name.toLowerCase() === fromDomain || fromDomain.endsWith(`.${d.name.toLowerCase()}`))
          )
        : undefined;
      if (!matched) {
        return {
          configured: true,
          fromAddress,
          fromDomain,
          apiReachable: true,
          domainVerified: false,
          domainStatus: 'NOT_FOUND',
          message: `Sender domain ${fromDomain ?? 'unknown'} was not found in Resend domains.`,
        };
      }
      const verified = String(matched.status || '').toLowerCase() === 'verified';
      return {
        configured: true,
        fromAddress,
        fromDomain,
        apiReachable: true,
        domainVerified: verified,
        domainStatus: verified ? 'VERIFIED' : 'PENDING',
        message: verified
          ? `Resend domain ${matched.name} is verified.`
          : `Resend domain ${matched.name} status is ${matched.status ?? 'pending'}.`,
      };
    });
  } catch {
    return {
      configured: true,
      fromAddress,
      fromDomain,
      apiReachable: false,
      domainVerified: null,
      domainStatus: 'UNKNOWN',
      message: 'Could not reach Resend domains API within timeout.',
    };
  }
}

export async function sendOutboxEmail(
  input: TransactionalEmailInput,
  options: OutboxEmailOptions = {}
): Promise<OutboxEmailResult> {
  if (isLocalAuthTestMode()) {
    return { kind: 'unavailable', channel: 'none' };
  }

  const resendKey = process.env.RESEND_API_KEY?.trim();
  const webhookUrl = process.env.EMAIL_WEBHOOK_URL?.trim();
  const fromEmail = resolveEmailFromAddress(process.env);
  const initialChannel: EmailProviderChannel | null = resendKey
    ? 'resend'
    : webhookUrl
      ? 'webhook'
      : null;

  if (!initialChannel) {
    logDeliveryUnavailable();
    return { kind: 'unavailable', channel: 'none' };
  }

  let reservationId: number | null = null;
  if (
    options.enforceQuota !== false &&
    (options.quotaDatabase !== undefined || hasQuotaDatabaseConfigured())
  ) {
    const slot = await reservePlatformEmailSlot({
      recipientEmail: input.to,
      emailType: options.emailType ?? 'OTHER',
      organizationId: options.organizationId ?? null,
      actorUserId: options.actorUserId ?? null,
      channel: initialChannel,
      database: options.quotaDatabase,
    });
    if (!slot.allowed) {
      logServerWarn('mailer.platform_daily_limit_reached', {
        organizationId: options.organizationId ?? undefined,
        actorId: options.actorUserId ?? undefined,
        context: {
          limit: PLATFORM_EMAIL_DAILY_LIMIT,
          used: slot.used,
          emailType: options.emailType ?? 'OTHER',
        },
      });
      return {
        kind: 'rejected',
        channel: initialChannel,
        status: 429,
        reason: 'PLATFORM_EMAIL_DAILY_LIMIT_REACHED',
      };
    }
    reservationId = slot.reservationId;
  }

  if (resendKey) {
    const attempt = await sendWithResend(input, resendKey, fromEmail, options.idempotencyKey);
    if (attempt.kind === 'accepted') {
      if (reservationId !== null) {
        await finalizePlatformEmailSlot({
          reservationId,
          status: 'SENT',
          channel: 'resend',
          providerMessageId: attempt.messageId,
          database: options.quotaDatabase,
        });
      }
      return toOutboxResult('resend', attempt);
    }
    logProviderAttemptFailure('resend', attempt);
    if (attempt.kind === 'ambiguous') {
      if (reservationId !== null) {
        await finalizePlatformEmailSlot({
          reservationId,
          status: 'SENT',
          channel: 'resend',
          errorCode: `ambiguous:${attempt.reason}`,
          database: options.quotaDatabase,
        });
      }
      return toOutboxResult('resend', attempt);
    }
    if (!webhookUrl) {
      if (reservationId !== null) {
        await finalizePlatformEmailSlot({
          reservationId,
          status: 'FAILED',
          channel: 'resend',
          errorCode: `resend_${attempt.status}`,
          database: options.quotaDatabase,
        });
      }
      return toOutboxResult('resend', attempt);
    }
  }

  if (!webhookUrl) {
    if (reservationId !== null) {
      await finalizePlatformEmailSlot({
        reservationId,
        status: 'FAILED',
        channel: 'resend',
        errorCode: 'unavailable',
        database: options.quotaDatabase,
      });
    }
    logDeliveryUnavailable();
    return { kind: 'unavailable', channel: 'none' };
  }

  const attempt = await sendWithWebhook(input, webhookUrl, fromEmail, options.idempotencyKey);
  if (attempt.kind === 'accepted' || attempt.kind === 'ambiguous') {
    if (reservationId !== null) {
      await finalizePlatformEmailSlot({
        reservationId,
        status: 'SENT',
        channel: 'webhook',
        ...(attempt.kind === 'accepted'
          ? { providerMessageId: attempt.messageId }
          : { errorCode: `ambiguous:${attempt.reason}` }),
        database: options.quotaDatabase,
      });
    }
  } else {
    logProviderAttemptFailure('webhook', attempt);
    if (reservationId !== null) {
      await finalizePlatformEmailSlot({
        reservationId,
        status: 'FAILED',
        channel: 'webhook',
        errorCode: `webhook_${attempt.status}`,
        database: options.quotaDatabase,
      });
    }
  }
  return toOutboxResult('webhook', attempt);
}

export async function sendTransactionalEmail(
  input: TransactionalEmailInput,
  options: OutboxEmailOptions = {}
): Promise<{ sent: boolean; channel: 'resend' | 'webhook' | 'console'; quotaExceeded?: boolean }> {
  const result = await sendOutboxEmail(input, options);
  if (result.kind === 'accepted') {
    return { sent: true, channel: result.channel };
  }
  if (result.kind === 'rejected' && result.reason === 'PLATFORM_EMAIL_DAILY_LIMIT_REACHED') {
    return { sent: false, channel: 'console', quotaExceeded: true };
  }
  return { sent: false, channel: 'console' };
}
