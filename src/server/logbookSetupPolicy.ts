import type { logbookSetupSchema } from '../lib/validation.ts';

type LogbookSetupInput = typeof logbookSetupSchema._output;

export interface ExistingLogbookRecords {
  tenantCount: number;
  invoiceCount: number;
  paymentCount: number;
}

export function isLogbookAutomationActive(property: {
  automationEnabled: boolean;
  logbookActivatedAt: Date | null;
  logbookActivatedByUserId: number | null;
  recordStatus?: string | null;
  deletedAt?: Date | string | null;
}): boolean {
  if (property.deletedAt !== null && property.deletedAt !== undefined) return false;
  if ((property.recordStatus ?? 'ACTIVE').toUpperCase() !== 'ACTIVE') return false;
  return Boolean(
    property.automationEnabled &&
      property.logbookActivatedAt &&
      property.logbookActivatedByUserId
  );
}

export function requiresExistingRecordReview(records: ExistingLogbookRecords): boolean {
  return records.tenantCount > 0 || records.invoiceCount > 0 || records.paymentCount > 0;
}

export interface LogbookBed {
  id: number;
  floorNumber: number;
  roomNumber: string;
  bedLabel: string;
  status: 'VACANT' | 'OCCUPIED' | 'RESERVED' | 'MAINTENANCE';
  hasActiveTenant: boolean;
}

export interface ExistingLogbookTenant {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
}

export interface LogbookIssue {
  rowType: 'tenant' | 'payment' | 'setup';
  rowIndex?: number;
  key?: string;
  field?: string;
  message: string;
}

export interface LogbookReview {
  issues: LogbookIssue[];
  summary: {
    tenants: number;
    occupiedBeds: number;
    outstandingRent: number;
    historicalPayments: number;
  };
}

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function normalizePhone(value: string | null | undefined): string {
  const digits = (value ?? '').replace(/\D/g, '');
  return digits.length === 12 && digits.startsWith('91') ? digits.slice(-10) : digits;
}

function normalizeEmail(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

function bedKey(roomNumber: string, bedLabel: string): string {
  return `${roomNumber.trim().toLowerCase()}\u0000${bedLabel.trim().toLowerCase()}`;
}

export function reviewLogbookSetup(
  input: LogbookSetupInput,
  beds: LogbookBed[],
  existingTenants: ExistingLogbookTenant[],
  asOfDate: string
): LogbookReview {
  const issues: LogbookIssue[] = [];
  const bedByKey = new Map<string, LogbookBed[]>();
  for (const bed of beds) {
    const key = bedKey(bed.roomNumber, bed.bedLabel);
    const matches = bedByKey.get(key) ?? [];
    matches.push(bed);
    bedByKey.set(key, matches);
  }
  const occupiedByImport = new Set<number>();
  const tenantKeys = new Set<string>();
  const phones = new Set<string>();
  const emails = new Set<string>();
  const contactPhones = new Set(existingTenants.map((tenant) => normalizePhone(tenant.phone)).filter(Boolean));
  const contactEmails = new Set(existingTenants.map((tenant) => normalizeEmail(tenant.email)).filter(Boolean));
  const tenantsByKey = new Map(input.tenants.map((tenant) => [tenant.key, tenant]));

  input.tenants.forEach((tenant, index) => {
    const rowIndex = index + 1;
    if (tenantKeys.has(tenant.key)) {
      issues.push({ rowType: 'tenant', rowIndex, key: tenant.key, field: 'key', message: 'Duplicate tenant row key.' });
    }
    tenantKeys.add(tenant.key);

    const phone = normalizePhone(tenant.phone);
    const email = normalizeEmail(tenant.email);
    if (!phone && !email) {
      issues.push({
        rowType: 'tenant',
        rowIndex,
        key: tenant.key,
        field: 'phone',
        message: 'Add a valid phone number or email address.',
      });
    }
    if (tenant.phone && (phone.length !== 10 || !/^\d{10}$/.test(phone))) {
      issues.push({ rowType: 'tenant', rowIndex, key: tenant.key, field: 'phone', message: 'Enter a valid Indian mobile number.' });
    }
    if (tenant.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      issues.push({ rowType: 'tenant', rowIndex, key: tenant.key, field: 'email', message: 'Enter a valid email address.' });
    }
    if (phone && (phones.has(phone) || contactPhones.has(phone))) {
      issues.push({ rowType: 'tenant', rowIndex, key: tenant.key, field: 'phone', message: 'This phone number is duplicated in the import or already belongs to a resident.' });
    }
    if (email && (emails.has(email) || contactEmails.has(email))) {
      issues.push({ rowType: 'tenant', rowIndex, key: tenant.key, field: 'email', message: 'This email is duplicated in the import or already belongs to a resident.' });
    }
    if (phone) phones.add(phone);
    if (email) emails.add(email);

    if (!isValidDate(tenant.joinDate) || tenant.joinDate > asOfDate) {
      issues.push({ rowType: 'tenant', rowIndex, key: tenant.key, field: 'joinDate', message: 'Enter a valid joining date that is not in the future.' });
    }
    if (tenant.dueDate && !isValidDate(tenant.dueDate)) {
      issues.push({ rowType: 'tenant', rowIndex, key: tenant.key, field: 'dueDate', message: 'Enter a valid due date.' });
    }
    if (tenant.openingBalance > 0 && !tenant.dueDate) {
      issues.push({ rowType: 'tenant', rowIndex, key: tenant.key, field: 'dueDate', message: 'A due date is required when an opening balance is outstanding.' });
    }

    const matchingBeds = bedByKey
      .get(bedKey(tenant.roomNumber, tenant.bedLabel))
      ?.filter((bed) => tenant.floorNumber === undefined || bed.floorNumber === tenant.floorNumber);
    if (!matchingBeds?.length) {
      issues.push({ rowType: 'tenant', rowIndex, key: tenant.key, field: 'bedLabel', message: 'The selected room and bed do not exist in this property.' });
    } else if (matchingBeds.length > 1) {
      issues.push({
        rowType: 'tenant',
        rowIndex,
        key: tenant.key,
        field: 'bedLabel',
        message: 'This room and bed match multiple floors. Select the floor number before importing this assignment.',
      });
    } else if (
      matchingBeds[0].status === 'MAINTENANCE' ||
      matchingBeds[0].status === 'OCCUPIED' ||
      matchingBeds[0].hasActiveTenant
    ) {
      issues.push({ rowType: 'tenant', rowIndex, key: tenant.key, field: 'bedLabel', message: 'The selected bed is not available.' });
    } else if (occupiedByImport.has(matchingBeds[0].id)) {
      issues.push({ rowType: 'tenant', rowIndex, key: tenant.key, field: 'bedLabel', message: 'More than one imported tenant is assigned to this bed.' });
    } else {
      occupiedByImport.add(matchingBeds[0].id);
    }
  });

  const paymentFingerprints = new Set<string>();
  input.payments.forEach((payment, index) => {
    const rowIndex = index + 1;
    const tenant = tenantsByKey.get(payment.tenantKey);
    if (!tenant) {
      issues.push({ rowType: 'payment', rowIndex, key: payment.tenantKey, field: 'tenantKey', message: 'Payment refers to a tenant that is not in this import.' });
      return;
    }
    if (!isValidDate(payment.paidAt) || payment.paidAt > asOfDate || payment.paidAt < tenant.joinDate) {
      issues.push({ rowType: 'payment', rowIndex, key: payment.tenantKey, field: 'paidAt', message: 'Enter a valid historical payment date on or after the joining date.' });
    }
    const fingerprint = [
      payment.tenantKey,
      payment.amount,
      payment.paidAt,
      payment.method,
      payment.reference.trim().toLowerCase(),
    ].join('\u0000');
    if (paymentFingerprints.has(fingerprint)) {
      issues.push({ rowType: 'payment', rowIndex, key: payment.tenantKey, field: 'amount', message: 'This historical payment duplicates another imported payment.' });
    }
    paymentFingerprints.add(fingerprint);
  });

  const historicalPayments = input.payments.reduce((total, payment) => total + payment.amount, 0);
  const outstandingRent = input.tenants.reduce((total, tenant) => total + tenant.openingBalance, 0);
  const maxInteger = 2147483647;
  if (
    input.tenants.some(
      (tenant) =>
        tenant.openingBalance +
          input.payments
            .filter((payment) => payment.tenantKey === tenant.key)
            .reduce((total, payment) => total + payment.amount, 0) >
        maxInteger
    )
  ) {
    issues.push({ rowType: 'setup', message: 'A tenant’s opening balance and historical payments exceed the supported ledger amount.' });
  }
  if (historicalPayments > maxInteger || outstandingRent > maxInteger) {
    issues.push({ rowType: 'setup', message: 'The imported totals exceed the supported ledger amount.' });
  }

  return {
    issues,
    summary: {
      tenants: input.tenants.length,
      occupiedBeds: occupiedByImport.size,
      outstandingRent,
      historicalPayments,
    },
  };
}
