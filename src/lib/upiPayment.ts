export type PaymentMethodKind = 'UPI' | 'BANK' | 'QR';

export interface OrganizationPaymentMethod {
  id: string;
  label: string;
  kind: PaymentMethodKind;
  upiId?: string;
  payeeName?: string;
  bankName?: string;
  accountNumber?: string;
  ifsc?: string;
  qrImageUrl?: string;
  isDefault: boolean;
  isActive: boolean;
}

export const MAX_ORGANIZATION_PAYMENT_METHODS = 6;
export const UPI_VPA_REGEX = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/;
export const IFSC_CODE_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;

export function isValidUpiVpa(value: string | null | undefined): boolean {
  const trimmed = String(value || '').trim();
  if (!trimmed || !UPI_VPA_REGEX.test(trimmed)) return false;
  const domain = trimmed.split('@')[1] || '';
  return domain.length >= 2 && !domain.startsWith('.') && !domain.endsWith('.') && !domain.includes('..');
}

export function sanitizeUpiText(value: string | null | undefined, maxLen = 60): string {
  return String(value || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[?&=<>#"']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function isUploadedQrReference(url: string | null | undefined): boolean {
  const trimmed = String(url || '').trim();
  return /^\/api\/files\/[1-9]\d*$/.test(trimmed);
}

export interface BuildUpiUriParams {
  upiId: string | null | undefined;
  payeeName?: string | null;
  amount?: number | null;
  note?: string | null;
}

function buildUpiQueryString(params: BuildUpiUriParams): string | null {
  const cleanVpa = String(params.upiId || '').trim();
  if (!isValidUpiVpa(cleanVpa)) return null;

  const qs = new URLSearchParams();
  qs.set('pa', cleanVpa);

  const pn = sanitizeUpiText(params.payeeName || 'Hostel', 50);
  if (pn) qs.set('pn', pn);

  if (typeof params.amount === 'number' && Number.isFinite(params.amount) && params.amount > 0) {
    qs.set('am', params.amount.toFixed(2));
  }

  qs.set('cu', 'INR');

  const tn = sanitizeUpiText(params.note, 50);
  if (tn) qs.set('tn', tn);

  // Use %20 instead of '+' for spaces because Indian UPI apps render '+' literally in payee/note strings.
  return qs.toString().replace(/\+/g, '%20');
}

export function buildUpiPaymentUri(params: BuildUpiUriParams): string | null {
  const query = buildUpiQueryString(params);
  return query ? `upi://pay?${query}` : null;
}

export interface UpiAppIntentUrls {
  upiUri: string;
  gpayUri: string;
  phonepeUri: string;
  paytmUri: string;
}

export function buildUpiAppIntentUrls(params: BuildUpiUriParams): UpiAppIntentUrls | null {
  const query = buildUpiQueryString(params);
  if (!query) return null;
  return {
    upiUri: `upi://pay?${query}`,
    gpayUri: `tez://upi/pay?${query}`,
    phonepeUri: `phonepe://pay?${query}`,
    paytmUri: `paytmmp://pay?${query}`,
  };
}

export interface OrganizationPaymentSource {
  upiId?: string | null;
  upiPayeeName?: string | null;
  bankDetails?: string | null;
  paymentMethods?: OrganizationPaymentMethod[] | null;
}

export function normalizePaymentMethodsList(
  rawList: ReadonlyArray<OrganizationPaymentMethod> | null | undefined
): OrganizationPaymentMethod[] {
  if (!Array.isArray(rawList) || rawList.length === 0) return [];
  const seenIds = new Set<string>();
  const cleaned: OrganizationPaymentMethod[] = [];

  for (let i = 0; i < rawList.length && cleaned.length < MAX_ORGANIZATION_PAYMENT_METHODS; i += 1) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;
    const kind: PaymentMethodKind =
      item.kind === 'BANK' || item.kind === 'QR' ? item.kind : 'UPI';
    const rawId = String(item.id || `pm-${i + 1}`)
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 48);
    let id = rawId || `pm-${i + 1}`;
    while (seenIds.has(id)) {
      id = `${id}-${i + 1}`;
    }
    seenIds.add(id);

    const upiId = String(item.upiId || '').trim();
    const payeeName = String(item.payeeName || '').trim().slice(0, 100);
    const bankName = String(item.bankName || '').trim().slice(0, 100);
    const accountNumber = String(item.accountNumber || '').trim().slice(0, 40);
    const ifsc = String(item.ifsc || '').trim().toUpperCase().slice(0, 11);
    const qrImageUrl = isUploadedQrReference(item.qrImageUrl) ? String(item.qrImageUrl).trim() : '';
    const label = String(item.label || '').trim().slice(0, 60) || `Account ${cleaned.length + 1}`;

    cleaned.push({
      id,
      label,
      kind,
      ...(upiId ? { upiId } : {}),
      ...(payeeName ? { payeeName } : {}),
      ...(bankName ? { bankName } : {}),
      ...(accountNumber ? { accountNumber } : {}),
      ...(ifsc ? { ifsc } : {}),
      ...(qrImageUrl ? { qrImageUrl } : {}),
      isDefault: Boolean(item.isDefault),
      isActive: item.isActive !== false,
    });
  }

  if (cleaned.length > 0) {
    let defaultIdx = cleaned.findIndex((m) => m.isDefault && m.isActive);
    if (defaultIdx < 0) defaultIdx = cleaned.findIndex((m) => m.isActive);
    if (defaultIdx < 0) defaultIdx = 0;
    return cleaned.map((m, idx) => ({ ...m, isDefault: idx === defaultIdx }));
  }

  return cleaned;
}

export function resolveOrganizationPaymentMethods(
  org: OrganizationPaymentSource | null | undefined,
  opts?: { activeOnly?: boolean }
): OrganizationPaymentMethod[] {
  if (!org) return [];
  const normalized = normalizePaymentMethodsList(org.paymentMethods);
  if (normalized.length > 0) {
    return opts?.activeOnly ? normalized.filter((m) => m.isActive) : normalized;
  }

  const fallbackList: OrganizationPaymentMethod[] = [];
  const upiId = String(org.upiId || '').trim();
  const payeeName = String(org.upiPayeeName || '').trim();
  if (upiId && isValidUpiVpa(upiId)) {
    fallbackList.push({
      id: 'primary-upi',
      label: payeeName ? `${payeeName} UPI` : 'Primary UPI',
      kind: 'UPI',
      upiId,
      payeeName: payeeName || undefined,
      isDefault: true,
      isActive: true,
    });
  }

  const bankDetails = String(org.bankDetails || '').trim();
  if (bankDetails) {
    fallbackList.push({
      id: 'primary-bank',
      label: 'Primary Bank Account',
      kind: 'BANK',
      payeeName: payeeName || undefined,
      accountNumber: bankDetails,
      isDefault: fallbackList.length === 0,
      isActive: true,
    });
  }

  return fallbackList;
}

export function formatBankAccountSummary(method: OrganizationPaymentMethod): string {
  const parts: string[] = [];
  if (method.bankName) parts.push(method.bankName);
  if (method.payeeName) parts.push(`A/C Name: ${method.payeeName}`);
  if (method.accountNumber) parts.push(`A/C: ${method.accountNumber}`);
  if (method.ifsc) parts.push(`IFSC: ${method.ifsc}`);
  if (method.upiId) parts.push(`UPI: ${method.upiId}`);
  return parts.join(' | ');
}

export function syncLegacyOrgPaymentFields(
  methods: ReadonlyArray<OrganizationPaymentMethod>,
  current: { upiId: string; upiPayeeName: string; bankDetails?: string }
): { upiId: string; upiPayeeName: string; bankDetails: string } {
  const active = methods.filter((m) => m.isActive);
  const primaryUpi =
    active.find((m) => m.isDefault && m.upiId && isValidUpiVpa(m.upiId)) ??
    active.find((m) => m.upiId && isValidUpiVpa(m.upiId)) ??
    methods.find((m) => m.upiId && isValidUpiVpa(m.upiId));

  const primaryHolder =
    active.find((m) => m.isDefault && m.payeeName) ??
    active.find((m) => m.payeeName) ??
    primaryUpi;

  const bankAccounts = active.filter((m) => m.kind === 'BANK' || Boolean(m.bankName || m.accountNumber));
  const bankDetails =
    bankAccounts.length > 0
      ? bankAccounts
          .map((m) => `${m.label}: ${formatBankAccountSummary(m)}`)
          .join('\n')
          .slice(0, 400)
      : (current.bankDetails ?? '').trim();

  return {
    upiId: primaryUpi?.upiId || current.upiId.trim(),
    upiPayeeName: primaryHolder?.payeeName || current.upiPayeeName.trim(),
    bankDetails,
  };
}
