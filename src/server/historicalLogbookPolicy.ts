import { z } from 'zod';

export type PropertyRecordStatus = 'ACTIVE' | 'ARCHIVED';
export type TenantRecordSource = 'LIVE' | 'HISTORICAL_IMPORT';

export function isActiveHostelProperty(property: {
  deletedAt?: Date | string | null;
  recordStatus?: string | null;
}): boolean {
  if (property.deletedAt !== null && property.deletedAt !== undefined) return false;
  return (property.recordStatus ?? 'ACTIVE').toUpperCase() === 'ACTIVE';
}

export function isArchivedHostelProperty(property: {
  deletedAt?: Date | string | null;
  recordStatus?: string | null;
}): boolean {
  if (property.deletedAt !== null && property.deletedAt !== undefined) return false;
  return (property.recordStatus ?? 'ACTIVE').toUpperCase() === 'ARCHIVED';
}

export function isHistoricalTenantRecord(tenant: {
  recordSource?: string | null;
}): boolean {
  return (tenant.recordSource ?? 'LIVE').toUpperCase() === 'HISTORICAL_IMPORT';
}

export function canTenantReceiveNotifications(tenant: {
  deletedAt?: Date | string | null;
  status?: string | null;
  recordSource?: string | null;
}): boolean {
  if (tenant.deletedAt !== null && tenant.deletedAt !== undefined) return false;
  if (isHistoricalTenantRecord(tenant)) return false;
  return tenant.status !== 'LEFT';
}

export function canPropertyBeArchived(input: {
  activeLiveTenants: number;
  occupiedBeds: number;
}): { allowed: boolean; reason?: string } {
  if (input.activeLiveTenants > 0) {
    return {
      allowed: false,
      reason: `Cannot archive hostel with ${input.activeLiveTenants} active or on-notice residents. Move out residents first.`,
    };
  }
  if (input.occupiedBeds > 0) {
    return {
      allowed: false,
      reason: `Cannot archive hostel with ${input.occupiedBeds} occupied beds. Vacate all beds first.`,
    };
  }
  return { allowed: true };
}

export const historicalStayPaymentEntrySchema = z.object({
  amount: z.coerce.number().int().min(1).max(10_000_000),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
  method: z.enum(['CASH', 'UPI', 'BANK', 'ONLINE', 'UNKNOWN']).default('UNKNOWN'),
  reference: z.string().trim().max(120).optional().default(''),
  notes: z.string().trim().max(240).optional().default(''),
});

export const createHistoricalStaySchema = z
  .object({
    propertyId: z.coerce.number().int().positive(),
    name: z.string().trim().min(2, 'Resident name is required').max(120),
    phone: z.string().trim().max(30).optional().default(''),
    email: z.string().trim().email('Valid email required').optional().or(z.literal('')),
    joinDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
    leaveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
    monthlyRent: z.preprocess(
      (value) => (value === '' || value === undefined || value === null ? null : Number(value)),
      z.number().int().min(0).max(500_000).nullable()
    ),
    historicalRoomNumber: z.string().trim().max(30).optional().default(''),
    historicalBedLabel: z.string().trim().max(40).optional().default(''),
    notes: z.string().trim().max(500).optional().default(''),
    historicalPaymentNotes: z.string().trim().max(1000).optional().default(''),
    historicalPayments: z.array(historicalStayPaymentEntrySchema).max(24).optional().default([]),
  })
  .superRefine((val, ctx) => {
    if (val.leaveDate < val.joinDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Move-out date cannot be before join date.',
        path: ['leaveDate'],
      });
    }
  });

export const updateHistoricalStaySchema = z
  .object({
    name: z.string().trim().min(2, 'Resident name is required').max(120),
    phone: z.string().trim().max(30).optional().default(''),
    email: z.string().trim().email('Valid email required').optional().or(z.literal('')),
    joinDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
    leaveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
    monthlyRent: z.preprocess(
      (value) => (value === '' || value === undefined || value === null ? null : Number(value)),
      z.number().int().min(0).max(500_000).nullable()
    ),
    historicalRoomNumber: z.string().trim().max(30).optional().default(''),
    historicalBedLabel: z.string().trim().max(40).optional().default(''),
    notes: z.string().trim().max(500).optional().default(''),
    historicalPaymentNotes: z.string().trim().max(1000).optional().default(''),
  })
  .superRefine((val, ctx) => {
    if (val.leaveDate < val.joinDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Move-out date cannot be before join date.',
        path: ['leaveDate'],
      });
    }
  });

export const createArchivedPropertySchema = z.object({
  name: z.string().trim().min(2, 'Hostel name is required').max(120),
  city: z.string().trim().min(2, 'City is required').max(80),
  locality: z.string().trim().max(80).optional().default('Archived Branch'),
  address: z.string().trim().max(240).optional().default('Closed / Historical Record'),
  genderType: z.enum(['BOYS', 'GIRLS', 'COED']).default('COED'),
  contactName: z.string().trim().max(80).optional().default('Historical Record'),
  contactPhone: z.string().trim().max(20).optional().default(''),
  description: z.string().trim().max(500).optional().default('Archived old or closed hostel preserved for historical records.'),
});

export function buildHistoricalTenantValues(input: {
  organizationId: number;
  propertyId: number;
  name: string;
  phone?: string | null;
  email?: string | null;
  joinDate: string;
  leaveDate: string;
  monthlyRent: number | null;
  historicalRoomNumber?: string | null;
  historicalBedLabel?: string | null;
  notes?: string | null;
  historicalPaymentNotes?: string | null;
}) {
  const cleanPhone = input.phone?.trim() ? input.phone.trim() : null;
  const cleanEmail = input.email?.trim() ? input.email.trim().toLowerCase() : null;
  return {
    organizationId: input.organizationId,
    propertyId: input.propertyId,
    bedId: null,
    userId: null,
    accountLinkStatus: 'NO_ACCOUNT' as const,
    name: input.name.trim(),
    phone: cleanPhone,
    email: cleanEmail,
    emailNotificationConsent: false,
    emailNotificationConsentAt: null,
    emailNotificationOptOutAt: null,
    whatsappNotificationConsent: false,
    whatsappNotificationConsentAt: null,
    whatsappNotificationOptOutAt: null,
    joinDate: input.joinDate,
    leaveDate: input.leaveDate,
    status: 'LEFT' as const,
    recordSource: 'HISTORICAL_IMPORT' as const,
    historicalRoomNumber: input.historicalRoomNumber?.trim() || null,
    historicalBedLabel: input.historicalBedLabel?.trim() || null,
    notes: input.notes?.trim() || null,
    historicalPaymentNotes: input.historicalPaymentNotes?.trim() || null,
    monthlyRent: input.monthlyRent,
    securityDeposit: 0,
  };
}

export function excludeHistoricalBillingRecords<
  TTenant extends { id: number; recordSource?: string | null },
  TInvoice extends { id: number; tenantId: number; amount?: number; source?: string | null },
  TPayment extends { invoiceId: number; tenantId: number; amount?: number; approvalStatus?: string | null; source?: string | null },
>(input: {
  tenants: readonly TTenant[];
  invoices: readonly TInvoice[];
  payments: readonly TPayment[];
}): {
  historicalTenantIds: Set<number>;
  historicalInvoiceIds: Set<number>;
  historicalOpeningPaidByInvoiceId: Map<number, number>;
  liveInvoices: TInvoice[];
  livePayments: TPayment[];
} {
  const historicalTenantIds = new Set(
    input.tenants.filter(isHistoricalTenantRecord).map((tenant) => tenant.id)
  );
  const paymentsByInvoice = new Map<number, TPayment[]>();
  for (const payment of input.payments) {
    const arr = paymentsByInvoice.get(payment.invoiceId) ?? [];
    arr.push(payment);
    paymentsByInvoice.set(payment.invoiceId, arr);
  }
  const historicalInvoiceIds = new Set<number>();
  const historicalOpeningPaidByInvoiceId = new Map<number, number>();

  for (const invoice of input.invoices) {
    if (historicalTenantIds.has(invoice.tenantId)) {
      historicalInvoiceIds.add(invoice.id);
      continue;
    }
    if ((invoice.source ?? 'NORMAL') === 'OPENING_BALANCE') {
      const invPayments = paymentsByInvoice.get(invoice.id) ?? [];
      const approvedHistoricalPaid = invPayments.reduce((sum, p) => {
        if (
          p.source === 'HISTORICAL_IMPORT' &&
          (p.approvalStatus === undefined || p.approvalStatus === null || String(p.approvalStatus).toUpperCase() === 'APPROVED')
        ) {
          return sum + Math.max(0, Math.round(Number(p.amount) || 0));
        }
        return sum;
      }, 0);
      const totalAmount = Math.max(0, Math.round(Number(invoice.amount) || 0));

      // Keep unpaid live opening-balance invoices visible on Home Screen & Rent tab even when they carry
      // historical partial payments; only hide settled historical-only opening invoices (0 remaining due).
      if (
        invPayments.length > 0 &&
        invPayments.every((p) => p.source === 'HISTORICAL_IMPORT') &&
        (invoice.amount === undefined || approvedHistoricalPaid >= totalAmount)
      ) {
        historicalInvoiceIds.add(invoice.id);
      } else if (approvedHistoricalPaid > 0) {
        historicalOpeningPaidByInvoiceId.set(invoice.id, approvedHistoricalPaid);
      }
    }
  }
  return {
    historicalTenantIds,
    historicalInvoiceIds,
    historicalOpeningPaidByInvoiceId,
    liveInvoices: input.invoices.filter((invoice) => !historicalInvoiceIds.has(invoice.id)),
    livePayments: input.payments.filter(
      (payment) =>
        payment.source !== 'HISTORICAL_IMPORT' &&
        !historicalTenantIds.has(payment.tenantId) &&
        !historicalInvoiceIds.has(payment.invoiceId)
    ),
  };
}
