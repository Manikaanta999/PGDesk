import { eq } from 'drizzle-orm';
import { isLocalAuthTestMode } from '../lib/authTestMode.ts';
import { decryptToken } from './utils/tokenCrypto.ts';

export type WhatsAppNotificationInput =
  | {
      type: 'RENT_REMINDER';
      organizationId?: number;
      recipient: string;
      propertyName: string;
      invoiceNumber: string;
      amountDue: number;
      dueDate: string;
      reminderKind: 'BEFORE_DUE' | 'OVERDUE';
    }
  | {
      type: 'PAYMENT_CONFIRMATION';
      organizationId?: number;
      recipient: string;
      propertyName: string;
      amountPaid: number;
      paidDate: string;
      receiptNumber: string;
    }
  | {
      type: 'TENANT_ADMISSION';
      organizationId?: number;
      recipient: string;
      propertyName: string;
      tenantName: string;
      roomLabel: string;
      joinDate: string;
    }
  | {
      type: 'COMPLAINT_STATUS';
      organizationId?: number;
      recipient: string;
      propertyName: string;
      complaintTitle: string;
      status: string;
    };

export type WhatsAppProviderResult =
  | { kind: 'accepted'; channel: 'whatsapp'; messageId: string }
  | { kind: 'unavailable'; channel: 'none'; reason: string; skipped?: boolean }
  | { kind: 'rejected'; channel: 'whatsapp'; reason: string; status?: number; errorCode?: string }
  | { kind: 'retryable'; channel: 'whatsapp'; status: number; errorCode?: string }
  | {
      kind: 'ambiguous';
      channel: 'whatsapp';
      reason: 'timeout' | 'network' | 'server' | 'malformed';
      status?: number;
    };

export type WhatsAppEnvironment = Record<string, string | undefined>;

export interface OrganizationWhatsAppSenderRecord {
  organizationId: number;
  wabaId: string;
  phoneNumberId: string;
  displayPhoneNumber: string;
  verifiedName: string | null;
  encryptedAccessToken: string;
  isCoexistence: boolean;
  usePlatformFallback: boolean;
  status: string;
  qualityRating: string;
}

export interface WhatsAppCloudOptions {
  environment?: WhatsAppEnvironment;
  fetchImplementation?: typeof fetch;
  timeoutMs?: number;
  organizationId?: number;
  resolveOrgConfig?: (organizationId: number) => Promise<OrganizationWhatsAppSenderRecord | null>;
}

interface TemplateParameter {
  type: 'text';
  text: string;
}

interface TemplateBodyComponent {
  type: 'body';
  parameters: TemplateParameter[];
}

export interface WhatsAppTemplateRequest {
  messaging_product: 'whatsapp';
  recipient_type: 'individual';
  to: string;
  type: 'template';
  template: {
    name: string;
    language: { code: string };
    components?: TemplateBodyComponent[];
  };
}

export interface MetaWhatsAppPlatformConfig {
  appId: string;
  appSecret: string;
  embeddedSignupConfigId: string;
  webhookVerifyToken: string;
  graphApiVersion: string;
  platformPhoneNumberId: string;
  platformAccessToken: string;
  platformFallbackAvailable: boolean;
}

export function resolveMetaWhatsAppPlatformConfig(
  environment: WhatsAppEnvironment = process.env
): MetaWhatsAppPlatformConfig {
  const appId = environment.META_APP_ID?.trim() || environment.WHATSAPP_APP_ID?.trim() || '';
  const appSecret =
    environment.META_APP_SECRET?.trim() || environment.WHATSAPP_APP_SECRET?.trim() || '';
  const embeddedSignupConfigId = environment.META_EMBEDDED_SIGNUP_CONFIG_ID?.trim() || '';
  const webhookVerifyToken =
    environment.META_WEBHOOK_VERIFY_TOKEN?.trim() ||
    environment.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim() ||
    '';
  const graphApiVersion =
    environment.META_GRAPH_API_VERSION?.trim() ||
    environment.WHATSAPP_GRAPH_API_VERSION?.trim() ||
    'v22.0';
  const platformPhoneNumberId = environment.WHATSAPP_PHONE_NUMBER_ID?.trim() || '';
  const platformAccessToken = environment.WHATSAPP_ACCESS_TOKEN?.trim() || '';

  return {
    appId,
    appSecret,
    embeddedSignupConfigId,
    webhookVerifyToken,
    graphApiVersion,
    platformPhoneNumberId,
    platformAccessToken,
    platformFallbackAvailable:
      /^\d+$/.test(platformPhoneNumberId) && platformAccessToken.length > 0,
  };
}

export async function defaultResolveOrgWhatsAppConfig(
  organizationId: number
): Promise<OrganizationWhatsAppSenderRecord | null> {
  const hasDatabaseConfig = Boolean(
    process.env.DATABASE_URL?.trim() ||
      (process.env.SQL_HOST?.trim() &&
        process.env.SQL_DB_NAME?.trim() &&
        (process.env.SQL_USER?.trim() || process.env.SQL_ADMIN_USER?.trim()) &&
        (process.env.SQL_PASSWORD || process.env.SQL_ADMIN_PASSWORD))
  );
  if (!hasDatabaseConfig) {
    return null;
  }
  const { db, schema } = await import('../db/index.ts');
  const [row] = await db
    .select()
    .from(schema.organizationWhatsappConfigs)
    .where(eq(schema.organizationWhatsappConfigs.organizationId, organizationId))
    .limit(1);
  return row ?? null;
}

const REQUEST_TIMEOUT_MS = 10_000;

const TEMPLATE_ENVIRONMENT_KEYS = {
  RENT_REMINDER: 'WHATSAPP_TEMPLATE_RENT_REMINDER',
  PAYMENT_CONFIRMATION: 'WHATSAPP_TEMPLATE_PAYMENT_CONFIRMATION',
  TENANT_ADMISSION: 'WHATSAPP_TEMPLATE_TENANT_ADMISSION',
  COMPLAINT_STATUS: 'WHATSAPP_TEMPLATE_COMPLAINT_STATUS',
} as const;

function templateValues(input: WhatsAppNotificationInput): string[] {
  switch (input.type) {
    case 'RENT_REMINDER':
      return [
        input.propertyName,
        input.invoiceNumber,
        String(input.amountDue),
        input.dueDate,
        input.reminderKind === 'OVERDUE' ? 'overdue' : 'upcoming',
      ];
    case 'PAYMENT_CONFIRMATION':
      return [input.propertyName, String(input.amountPaid), input.paidDate, input.receiptNumber];
    case 'TENANT_ADMISSION':
      return [input.propertyName, input.tenantName, input.roomLabel, input.joinDate];
    case 'COMPLAINT_STATUS':
      return [input.propertyName, input.complaintTitle, input.status];
  }
}

export function normalizeWhatsAppPhone(
  value: string,
  defaultCountryCode?: string
): string | null {
  const trimmed = value.trim();
  if (!trimmed || !/^[+0-9\s().-]+$/.test(trimmed)) return null;

  const compact = trimmed.replace(/[\s().-]/g, '');
  let internationalDigits: string;
  if (compact.startsWith('+')) {
    internationalDigits = compact.slice(1);
  } else if (compact.startsWith('00')) {
    internationalDigits = compact.slice(2);
  } else {
    if (!defaultCountryCode || !/^[1-9]\d{0,2}$/.test(defaultCountryCode)) return null;
    let nationalDigits = compact;
    if (nationalDigits.startsWith('0') && nationalDigits.length >= 9) {
      nationalDigits = nationalDigits.slice(1);
    }
    if (
      nationalDigits.startsWith(defaultCountryCode) &&
      nationalDigits.length >= defaultCountryCode.length + 7
    ) {
      internationalDigits = nationalDigits;
    } else {
      internationalDigits = `${defaultCountryCode}${nationalDigits}`;
    }
  }

  return /^[1-9]\d{7,14}$/.test(internationalDigits) ? `+${internationalDigits}` : null;
}

export function parseMetaGraphError(rawBodyText: string): {
  errorCode?: string;
  errorMessage?: string;
} {
  if (!rawBodyText.trim()) return {};
  try {
    const parsed = JSON.parse(rawBodyText) as {
      error?: { code?: number | string; error_subcode?: number | string; message?: string };
    };
    const rawCode = parsed?.error?.code;
    const errorCode =
      rawCode !== undefined && rawCode !== null && String(rawCode).trim().length > 0
        ? String(rawCode).trim()
        : undefined;

    let errorMessage: string | undefined;
    if (errorCode === '131042') {
      errorMessage =
        'Meta Business payment method is missing or billing needs attention in Meta Business Suite.';
    } else if (errorCode === '132001') {
      errorMessage =
        'WhatsApp message template does not exist or is not approved for this language.';
    } else if (typeof parsed?.error?.message === 'string' && parsed.error.message.trim()) {
      errorMessage = parsed.error.message.trim().slice(0, 240);
    }

    return {
      ...(errorCode ? { errorCode } : {}),
      ...(errorMessage ? { errorMessage } : {}),
    };
  } catch {
    return {};
  }
}

function getEffectiveTemplateName(
  input: WhatsAppNotificationInput,
  environment: WhatsAppEnvironment,
  hasOrgConfig: boolean
): { templateName?: string; error?: string } {
  const templateKey = TEMPLATE_ENVIRONMENT_KEYS[input.type];
  const configured = environment[templateKey]?.trim();
  if (configured) {
    if (!/^[a-z0-9_]{1,512}$/.test(configured)) {
      return { error: `Invalid WhatsApp template configuration: ${templateKey}.` };
    }
    return { templateName: configured };
  }
  if (hasOrgConfig && input.type === 'RENT_REMINDER') {
    return { templateName: 'pgmantra_rent_reminder' };
  }
  return { error: `Missing WhatsApp template configuration: ${templateKey}.` };
}

function getPlatformConfiguration(
  input: WhatsAppNotificationInput,
  environment: WhatsAppEnvironment
):
  | {
      token: string;
      phoneNumberId: string;
      apiVersion: string;
      languageCode: string;
      defaultCountryCode: string;
      templateName: string;
    }
  | { error: string } {
  const required = [
    'WHATSAPP_ACCESS_TOKEN',
    'WHATSAPP_PHONE_NUMBER_ID',
    'WHATSAPP_GRAPH_API_VERSION',
    'WHATSAPP_TEMPLATE_LANGUAGE_CODE',
    'WHATSAPP_DEFAULT_COUNTRY_CODE',
  ];
  const templateKey = TEMPLATE_ENVIRONMENT_KEYS[input.type];
  if (input.type === 'RENT_REMINDER') required.push(templateKey);
  const missing = required.filter((key) => !environment[key]?.trim());
  if (missing.length > 0) {
    return { error: `Missing required WhatsApp configuration: ${missing.join(', ')}.` };
  }

  const token = environment.WHATSAPP_ACCESS_TOKEN!.trim();
  const phoneNumberId = environment.WHATSAPP_PHONE_NUMBER_ID!.trim();
  const apiVersion =
    environment.WHATSAPP_GRAPH_API_VERSION?.trim() ||
    environment.META_GRAPH_API_VERSION?.trim() ||
    'v22.0';
  const languageCode = environment.WHATSAPP_TEMPLATE_LANGUAGE_CODE!.trim();
  const defaultCountryCode = environment.WHATSAPP_DEFAULT_COUNTRY_CODE!.trim();
  const templateName = environment[templateKey]?.trim();

  if (!/^\d+$/.test(phoneNumberId)) {
    return {
      error: 'Invalid WhatsApp configuration: WHATSAPP_PHONE_NUMBER_ID must contain digits only.',
    };
  }
  if (!/^v\d+\.\d+$/.test(apiVersion)) {
    return {
      error: 'Invalid WhatsApp configuration: WHATSAPP_GRAPH_API_VERSION must look like vNN.N.',
    };
  }
  if (!/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(languageCode)) {
    return {
      error: 'Invalid WhatsApp configuration: WHATSAPP_TEMPLATE_LANGUAGE_CODE is invalid.',
    };
  }
  if (!/^[1-9]\d{0,2}$/.test(defaultCountryCode)) {
    return {
      error: 'Invalid WhatsApp configuration: WHATSAPP_DEFAULT_COUNTRY_CODE is invalid.',
    };
  }
  if (!templateName) {
    return { error: `Missing WhatsApp template configuration: ${templateKey}.` };
  }
  if (!/^[a-z0-9_]{1,512}$/.test(templateName)) {
    return { error: `Invalid WhatsApp template configuration: ${templateKey}.` };
  }

  return { token, phoneNumberId, apiVersion, languageCode, defaultCountryCode, templateName };
}

export function buildWhatsAppTemplateRequest(
  input: WhatsAppNotificationInput,
  templateName: string,
  languageCode: string,
  defaultCountryCode: string
): WhatsAppTemplateRequest | null {
  const phone = normalizeWhatsAppPhone(input.recipient, defaultCountryCode);
  if (!phone || !input.propertyName.trim()) return null;

  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: phone.slice(1),
    type: 'template',
    template: {
      name: templateName,
      language: { code: languageCode },
      components: [
        {
          type: 'body',
          parameters: templateValues(input).map((text) => ({ type: 'text', text })),
        },
      ],
    },
  };
}

function classifyProviderFailure(
  status: number,
  parsedError?: { errorCode?: string; errorMessage?: string }
): WhatsAppProviderResult {
  if (status === 429) {
    return {
      kind: 'retryable',
      channel: 'whatsapp',
      status,
      ...(parsedError?.errorCode ? { errorCode: parsedError.errorCode } : {}),
    };
  }
  if (status === 408 || status === 409 || status >= 500) {
    return { kind: 'ambiguous', channel: 'whatsapp', reason: 'server', status };
  }
  if (status >= 400) {
    return {
      kind: 'rejected',
      channel: 'whatsapp',
      reason: parsedError?.errorMessage ?? 'Meta rejected the request.',
      status,
      ...(parsedError?.errorCode ? { errorCode: parsedError.errorCode } : {}),
    };
  }
  return { kind: 'ambiguous', channel: 'whatsapp', reason: 'server', status };
}

function readMessageId(payload: unknown): string | null {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('messages' in payload) ||
    !Array.isArray(payload.messages)
  ) {
    return null;
  }
  const first = payload.messages[0];
  if (
    typeof first !== 'object' ||
    first === null ||
    !('id' in first) ||
    typeof first.id !== 'string' ||
    !first.id.trim()
  ) {
    return null;
  }
  return first.id;
}

async function requestWithTimeout<T>(
  request: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('WhatsApp request timed out.'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => request(controller.signal)), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function sendWhatsAppCloudMessage(
  input: WhatsAppNotificationInput,
  options: WhatsAppCloudOptions = {}
): Promise<WhatsAppProviderResult> {
  const environment = options.environment ?? process.env;
  if (isLocalAuthTestMode() || isLocalAuthTestMode(environment)) {
    return {
      kind: 'unavailable',
      channel: 'none',
      reason: 'WhatsApp delivery is disabled in local authentication test mode.',
    };
  }

  const organizationId = options.organizationId ?? input.organizationId;
  let token = '';
  let phoneNumberId = '';
  let apiVersion = resolveMetaWhatsAppPlatformConfig(environment).graphApiVersion;
  let languageCode = environment.WHATSAPP_TEMPLATE_LANGUAGE_CODE?.trim() || 'en';
  let defaultCountryCode = environment.WHATSAPP_DEFAULT_COUNTRY_CODE?.trim() || '91';
  let templateName = '';

  if (organizationId !== undefined) {
    const resolveOrgConfig = options.resolveOrgConfig ?? defaultResolveOrgWhatsAppConfig;
    const orgRow = await resolveOrgConfig(organizationId);
    if (orgRow && orgRow.status === 'CONNECTED') {
      try {
        token = decryptToken(orgRow.encryptedAccessToken, environment);
      } catch {
        return {
          kind: 'unavailable',
          channel: 'none',
          reason: 'Connected WhatsApp token could not be decrypted.',
        };
      }
      phoneNumberId = orgRow.phoneNumberId.trim();
      const tpl = getEffectiveTemplateName(input, environment, true);
      if (tpl.error || !tpl.templateName) {
        return {
          kind: 'unavailable',
          channel: 'none',
          reason: tpl.error ?? 'Missing WhatsApp template configuration.',
        };
      }
      templateName = tpl.templateName;
    } else if (orgRow && orgRow.usePlatformFallback === false) {
      return {
        kind: 'unavailable',
        channel: 'none',
        skipped: true,
        reason: 'WHATSAPP_NOT_CONNECTED',
      };
    } else {
      const config = getPlatformConfiguration(input, environment);
      if ('error' in config) {
        return {
          kind: 'unavailable',
          channel: 'none',
          skipped: true,
          reason: 'WHATSAPP_NOT_CONNECTED',
        };
      }
      ({ token, phoneNumberId, apiVersion, languageCode, defaultCountryCode, templateName } =
        config);
    }
  } else {
    const config = getPlatformConfiguration(input, environment);
    if ('error' in config) {
      return { kind: 'unavailable', channel: 'none', reason: config.error };
    }
    ({ token, phoneNumberId, apiVersion, languageCode, defaultCountryCode, templateName } = config);
  }

  if (!/^v\d+\.\d+$/.test(apiVersion) || !/^\d+$/.test(phoneNumberId)) {
    return { kind: 'unavailable', channel: 'none', reason: 'Invalid WhatsApp sender configuration.' };
  }

  const body = buildWhatsAppTemplateRequest(input, templateName, languageCode, defaultCountryCode);
  if (!body) {
    return {
      kind: 'rejected',
      channel: 'whatsapp',
      reason: 'Recipient phone number or property name is invalid.',
    };
  }

  const fetchImplementation = options.fetchImplementation ?? fetch;
  try {
    return await requestWithTimeout(async (signal) => {
      const response = await fetchImplementation(
        `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
          signal,
        }
      );
      if (!response.ok) {
        const status = response.status;
        const text = await response.text().catch(() => '');
        return classifyProviderFailure(status, parseMetaGraphError(text));
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        return { kind: 'ambiguous', channel: 'whatsapp', reason: 'malformed' };
      }
      const messageId = readMessageId(payload);
      return messageId
        ? { kind: 'accepted', channel: 'whatsapp', messageId }
        : { kind: 'ambiguous', channel: 'whatsapp', reason: 'malformed' };
    }, options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  } catch (error) {
    return {
      kind: 'ambiguous',
      channel: 'whatsapp',
      reason:
        error instanceof Error && error.message === 'WhatsApp request timed out.'
          ? 'timeout'
          : 'network',
    };
  }
}

export interface SendTemplateMessageParams {
  organizationId: number;
  to: string;
  templateName: string;
  languageCode?: string;
  bodyParameters?: string[];
  allowPlatformFallback?: boolean;
  forcePlatformFallback?: boolean;
}

export interface SendTemplateMessageResult {
  ok: boolean;
  skipped: boolean;
  source: 'ORGANIZATION' | 'PLATFORM' | 'NONE';
  providerMessageId: string | null;
  phoneNumberId: string | null;
  reason?: string;
  errorCode?: string | null;
  errorMessage?: string | null;
  retryable?: boolean;
}

export async function sendTemplateMessage(
  params: SendTemplateMessageParams,
  options: Omit<WhatsAppCloudOptions, 'organizationId'> = {}
): Promise<SendTemplateMessageResult> {
  const environment = options.environment ?? process.env;
  if (isLocalAuthTestMode() || isLocalAuthTestMode(environment)) {
    return {
      ok: false,
      skipped: true,
      source: 'NONE',
      providerMessageId: null,
      phoneNumberId: null,
      reason: 'WhatsApp delivery is disabled in local authentication test mode.',
      errorCode: null,
      errorMessage: 'WhatsApp delivery is disabled in local authentication test mode.',
    };
  }

  const platform = resolveMetaWhatsAppPlatformConfig(environment);
  const defaultCountryCode = environment.WHATSAPP_DEFAULT_COUNTRY_CODE?.trim() || '91';
  const normalizedPhone = normalizeWhatsAppPhone(params.to, defaultCountryCode);
  if (!normalizedPhone) {
    return {
      ok: false,
      skipped: false,
      source: 'NONE',
      providerMessageId: null,
      phoneNumberId: null,
      reason: 'INVALID_RECIPIENT',
      errorCode: null,
      errorMessage: 'Recipient mobile number is invalid.',
    };
  }

  let token = '';
  let phoneNumberId = '';
  let source: 'ORGANIZATION' | 'PLATFORM' = 'ORGANIZATION';

  const resolveOrgConfig = options.resolveOrgConfig ?? defaultResolveOrgWhatsAppConfig;
  const orgRow = params.forcePlatformFallback
    ? null
    : await resolveOrgConfig(params.organizationId);

  if (orgRow && orgRow.status === 'CONNECTED') {
    token = decryptToken(orgRow.encryptedAccessToken, environment);
    phoneNumberId = orgRow.phoneNumberId.trim();
    source = 'ORGANIZATION';
  } else if (
    (params.forcePlatformFallback ||
      ((params.allowPlatformFallback ?? (orgRow ? orgRow.usePlatformFallback : true)) &&
        platform.platformFallbackAvailable)) &&
    platform.platformFallbackAvailable
  ) {
    token = platform.platformAccessToken;
    phoneNumberId = platform.platformPhoneNumberId;
    source = 'PLATFORM';
  } else {
    return {
      ok: false,
      skipped: true,
      source: 'NONE',
      providerMessageId: null,
      phoneNumberId: null,
      reason: 'WHATSAPP_NOT_CONNECTED',
      errorCode: null,
      errorMessage: 'WhatsApp is not connected for this organization.',
    };
  }

  const languageCode =
    params.languageCode?.trim() ||
    (params.templateName === 'hello_world' ? 'en_US' : environment.WHATSAPP_TEMPLATE_LANGUAGE_CODE?.trim() || 'en');

  const requestBody: WhatsAppTemplateRequest = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: normalizedPhone.slice(1),
    type: 'template',
    template: {
      name: params.templateName,
      language: { code: languageCode },
      ...(params.bodyParameters && params.bodyParameters.length > 0
        ? {
            components: [
              {
                type: 'body',
                parameters: params.bodyParameters.map((text) => ({ type: 'text', text })),
              },
            ],
          }
        : {}),
    },
  };

  const fetchImplementation = options.fetchImplementation ?? fetch;
  try {
    return await requestWithTimeout(async (signal) => {
      const response = await fetchImplementation(
        `https://graph.facebook.com/${platform.graphApiVersion}/${phoneNumberId}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(requestBody),
          signal,
        }
      );
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        const parsedErr = parseMetaGraphError(text);
        return {
          ok: false,
          skipped: false,
          source,
          providerMessageId: null,
          phoneNumberId,
          reason: response.status === 429 ? 'RATE_LIMITED' : 'META_API_ERROR',
          errorCode: parsedErr.errorCode ?? String(response.status),
          errorMessage: parsedErr.errorMessage ?? `Meta returned HTTP ${response.status}.`,
          retryable: response.status === 429 || response.status >= 500,
        };
      }
      const payload = await response.json().catch(() => null);
      const messageId = readMessageId(payload);
      return {
        ok: Boolean(messageId),
        skipped: false,
        source,
        providerMessageId: messageId,
        phoneNumberId,
        errorCode: null,
        errorMessage: messageId ? null : 'Meta accepted the request without returning a message ID.',
      };
    }, options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  } catch (err) {
    return {
      ok: false,
      skipped: false,
      source,
      providerMessageId: null,
      phoneNumberId,
      reason: 'NETWORK_OR_TIMEOUT',
      errorCode: null,
      errorMessage:
        err instanceof Error && err.message === 'WhatsApp request timed out.'
          ? 'WhatsApp request timed out.'
          : 'Network error communicating with Meta Graph API.',
      retryable: true,
    };
  }
}
