import { isLocalAuthTestMode } from '../lib/authTestMode.ts';
import { logServerError, logServerInfo } from './safeLogger.ts';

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
  | { kind: 'rejected'; status: number }
  | { kind: 'retryable'; status: number }
  | { kind: 'ambiguous'; reason: 'timeout' | 'network' | 'server' | 'malformed'; status?: number };

export type OutboxEmailResult =
  | { kind: 'accepted'; channel: EmailProviderChannel; messageId?: string }
  | { kind: 'unavailable'; channel: 'none' }
  | { kind: 'rejected'; channel: EmailProviderChannel; status: number }
  | { kind: 'retryable'; channel: EmailProviderChannel; status: number }
  | {
      kind: 'ambiguous';
      channel: EmailProviderChannel;
      reason: 'timeout' | 'network' | 'server' | 'malformed';
      status?: number;
    };

export interface OutboxEmailOptions {
  idempotencyKey?: string;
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

function classifyHttpFailure(status: number): ProviderAttempt {
  if (status === 429) return { kind: 'retryable', status };
  if (status >= 400 && status < 500 && status !== 408 && status !== 409) {
    return { kind: 'rejected', status };
  }
  return { kind: 'ambiguous', reason: 'server', status };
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
        await response.body?.cancel();
        return classifyHttpFailure(status);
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
      await response.body?.cancel();
      return response.ok ? { kind: 'accepted' } : classifyHttpFailure(response.status);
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
  if (attempt.kind === 'rejected') {
    logServerError('mailer.provider_rejected', undefined, {
      context: { channel, kind: attempt.kind, httpStatus: attempt.status },
    });
  } else if (attempt.kind === 'retryable') {
    logServerError('mailer.provider_retryable', undefined, {
      context: { channel, kind: attempt.kind, httpStatus: attempt.status },
    });
  } else {
    logServerError('mailer.provider_ambiguous', undefined, {
      context: { channel, kind: attempt.kind, reason: attempt.reason, httpStatus: attempt.status },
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
  return { ...attempt, channel };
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
  return 'PGDesk <noreply@pgdesk.in>';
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

  if (resendKey) {
    const attempt = await sendWithResend(input, resendKey, fromEmail, options.idempotencyKey);
    if (attempt.kind === 'accepted') {
      return toOutboxResult('resend', attempt);
    }
    logProviderAttemptFailure('resend', attempt);
    if (attempt.kind === 'ambiguous') return toOutboxResult('resend', attempt);
    if (!webhookUrl) return toOutboxResult('resend', attempt);
  }

  if (!webhookUrl) {
    logDeliveryUnavailable();
    return { kind: 'unavailable', channel: 'none' };
  }

  const attempt = await sendWithWebhook(input, webhookUrl, fromEmail, options.idempotencyKey);
  if (attempt.kind !== 'accepted') logProviderAttemptFailure('webhook', attempt);
  return toOutboxResult('webhook', attempt);
}

export async function sendTransactionalEmail(
  input: TransactionalEmailInput
): Promise<{ sent: boolean; channel: 'resend' | 'webhook' | 'console' }> {
  const result = await sendOutboxEmail(input);
  if (result.kind === 'accepted') {
    return { sent: true, channel: result.channel };
  }
  return { sent: false, channel: 'console' };
}
