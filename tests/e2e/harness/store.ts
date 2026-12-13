import '../helpers/safeEnv.ts';
import { hashToken } from '../../../src/lib/security.ts';
import type {
  AuditLogRecord,
  BedRecord,
  ComplaintCommentRecord,
  ComplaintRecord,
  DailyLogbookEntryRecord,
  EnquiryRecord,
  ExpenseRecord,
  FloorRecord,
  InAppNotificationRecord,
  InvitationRecord,
  InvoiceRecord,
  MoveOutRequestRecord,
  NoticeRecord,
  NotificationOutboxRecord,
  OrganizationRecord,
  PaymentGatewayOrderRecord,
  PaymentRecord,
  PaymentReversalRecord,
  PropertyRecord,
  RateLimitBucketRecord,
  RoomRecord,
  TenantRecord,
  UploadedFileRecord,
  UserRecord,
  UserSessionRecord,
} from './types.ts';

export class StoreConstraintError extends Error {
  readonly code = '23505';
  constructor(readonly constraint: string, message: string) {
    super(message);
  }
}

export class InMemoryStore {
  organizations: OrganizationRecord[] = [];
  users: UserRecord[] = [];
  userSessions: UserSessionRecord[] = [];
  properties: PropertyRecord[] = [];
  floors: FloorRecord[] = [];
  rooms: RoomRecord[] = [];
  beds: BedRecord[] = [];
  tenants: TenantRecord[] = [];
  invitations: InvitationRecord[] = [];
  rateLimitBuckets = new Map<string, RateLimitBucketRecord>();
  invoices: InvoiceRecord[] = [];
  payments: PaymentRecord[] = [];
  paymentReversals: PaymentReversalRecord[] = [];
  paymentGatewayOrders: PaymentGatewayOrderRecord[] = [];
  expenses: ExpenseRecord[] = [];
  complaints: ComplaintRecord[] = [];
  complaintComments: ComplaintCommentRecord[] = [];
  notices: NoticeRecord[] = [];
  enquiries: EnquiryRecord[] = [];
  dailyLogbookEntries: DailyLogbookEntryRecord[] = [];
  uploadedFiles: UploadedFileRecord[] = [];
  notificationOutbox: NotificationOutboxRecord[] = [];
  inAppNotifications: InAppNotificationRecord[] = [];
  moveOutRequests: MoveOutRequestRecord[] = [];
  auditLogs: AuditLogRecord[] = [];

  private sequences = new Map<string, number>();

  nextId(table: string): number {
    const next = (this.sequences.get(table) ?? 0) + 1;
    this.sequences.set(table, next);
    return next;
  }

  reset(): void {
    this.organizations = [];
    this.users = [];
    this.userSessions = [];
    this.properties = [];
    this.floors = [];
    this.rooms = [];
    this.beds = [];
    this.tenants = [];
    this.invitations = [];
    this.rateLimitBuckets.clear();
    this.invoices = [];
    this.payments = [];
    this.paymentReversals = [];
    this.paymentGatewayOrders = [];
    this.expenses = [];
    this.complaints = [];
    this.complaintComments = [];
    this.notices = [];
    this.enquiries = [];
    this.dailyLogbookEntries = [];
    this.uploadedFiles = [];
    this.notificationOutbox = [];
    this.inAppNotifications = [];
    this.moveOutRequests = [];
    this.auditLogs = [];
    this.sequences.clear();
  }

  checkRateLimit(key: string, maxRequests: number, windowMs: number, nowMs: number): boolean {
    for (const [k, bucket] of this.rateLimitBuckets.entries()) {
      if (bucket.resetAt.getTime() <= nowMs) {
        this.rateLimitBuckets.delete(k);
      }
    }
    const keyHash = hashToken(key);
    const existing = this.rateLimitBuckets.get(keyHash);
    if (!existing || existing.resetAt.getTime() <= nowMs) {
      this.rateLimitBuckets.set(keyHash, {
        keyHash,
        count: 1,
        resetAt: new Date(nowMs + windowMs),
      });
      return true;
    }
    if (existing.count >= maxRequests) {
      existing.count = maxRequests + 1;
      return false;
    }
    existing.count += 1;
    return true;
  }

  insertOrganization(record: Omit<OrganizationRecord, 'id'> & { id?: number }): OrganizationRecord {
    if (this.organizations.some((o) => o.slug === record.slug)) {
      throw new StoreConstraintError('organizations_slug_idx', 'Duplicate organization slug.');
    }
    const row: OrganizationRecord = { ...record, id: record.id ?? this.nextId('organizations') };
    this.organizations.push(row);
    return row;
  }

  insertUser(record: Omit<UserRecord, 'id'> & { id?: number }): UserRecord {
    const emailLower = record.email.trim().toLowerCase();
    if (this.users.some((u) => u.email.trim().toLowerCase() === emailLower)) {
      throw new StoreConstraintError('users_email_idx', 'Duplicate user email.');
    }
    if (record.uid && this.users.some((u) => u.uid === record.uid)) {
      throw new StoreConstraintError('users_uid_idx', 'Duplicate Firebase UID.');
    }
    const row: UserRecord = { ...record, email: emailLower, id: record.id ?? this.nextId('users') };
    this.users.push(row);
    return row;
  }

  insertProperty(record: Omit<PropertyRecord, 'id'> & { id?: number }): PropertyRecord {
    if (this.properties.some((p) => p.slug === record.slug)) {
      throw new StoreConstraintError('properties_slug_idx', 'Duplicate property slug.');
    }
    const row: PropertyRecord = { ...record, id: record.id ?? this.nextId('properties') };
    this.properties.push(row);
    return row;
  }

  insertBed(record: Omit<BedRecord, 'id'> & { id?: number }): BedRecord {
    if (this.beds.some((b) => b.roomId === record.roomId && b.bedLabel === record.bedLabel)) {
      throw new StoreConstraintError('beds_room_label_idx', 'Duplicate bed label in room.');
    }
    const row: BedRecord = { ...record, id: record.id ?? this.nextId('beds') };
    this.beds.push(row);
    return row;
  }

  insertTenant(record: Omit<TenantRecord, 'id'> & { id?: number }): TenantRecord {
    if (
      record.bedId !== null &&
      record.deletedAt === null &&
      (record.status === 'ACTIVE' || record.status === 'NOTICE')
    ) {
      const conflict = this.tenants.some(
        (t) =>
          t.bedId === record.bedId &&
          t.deletedAt === null &&
          (t.status === 'ACTIVE' || t.status === 'NOTICE')
      );
      if (conflict) {
        throw new StoreConstraintError('tenants_active_bed_idx', 'Bed already has an active resident.');
      }
    }
    const row: TenantRecord = { ...record, id: record.id ?? this.nextId('tenants') };
    this.tenants.push(row);
    return row;
  }

  updateTenantBed(tenantId: number, targetPropertyId: number, targetBedId: number | null, now: Date): TenantRecord {
    const tenant = this.tenants.find((t) => t.id === tenantId);
    if (!tenant) throw new Error('Tenant not found');
    if (
      targetBedId !== null &&
      tenant.deletedAt === null &&
      (tenant.status === 'ACTIVE' || tenant.status === 'NOTICE')
    ) {
      const conflict = this.tenants.some(
        (t) =>
          t.id !== tenantId &&
          t.bedId === targetBedId &&
          t.deletedAt === null &&
          (t.status === 'ACTIVE' || t.status === 'NOTICE')
      );
      if (conflict) {
        throw new StoreConstraintError('tenants_active_bed_idx', 'Bed already has an active resident.');
      }
    }
    tenant.propertyId = targetPropertyId;
    tenant.bedId = targetBedId;
    tenant.updatedAt = now;
    return tenant;
  }

  insertInvitation(record: Omit<InvitationRecord, 'id'> & { id?: number }): InvitationRecord {
    if (this.invitations.some((i) => i.tokenHash === record.tokenHash)) {
      throw new StoreConstraintError('invitations_token_hash_idx', 'Duplicate invitation token hash.');
    }
    const row: InvitationRecord = { ...record, id: record.id ?? this.nextId('invitations') };
    this.invitations.push(row);
    return row;
  }

  insertInvoice(record: Omit<InvoiceRecord, 'id'> & { id?: number }): InvoiceRecord {
    if (
      this.invoices.some(
        (i) => i.organizationId === record.organizationId && i.invoiceNumber === record.invoiceNumber
      )
    ) {
      throw new StoreConstraintError('invoices_number_idx', 'Duplicate invoice number.');
    }
    if (record.source === 'NORMAL') {
      const dupNormal = this.invoices.some(
        (i) =>
          i.source === 'NORMAL' &&
          i.tenantId === record.tenantId &&
          i.periodYear === record.periodYear &&
          i.periodMonth === record.periodMonth
      );
      if (dupNormal) {
        throw new StoreConstraintError(
          'invoices_tenant_period_normal_idx',
          'Invoice already exists for tenant in this period.'
        );
      }
    }
    const row: InvoiceRecord = { ...record, id: record.id ?? this.nextId('invoices') };
    this.invoices.push(row);
    return row;
  }

  insertPayment(record: Omit<PaymentRecord, 'id'> & { id?: number }): PaymentRecord {
    if (record.idempotencyKey !== null && record.idempotencyKey !== undefined) {
      const dupKey = this.payments.some(
        (p) => p.organizationId === record.organizationId && p.idempotencyKey === record.idempotencyKey
      );
      if (dupKey) {
        throw new StoreConstraintError('payments_org_idempotency_idx', 'Duplicate payment idempotencyKey.');
      }
    }
    const row: PaymentRecord = { ...record, id: record.id ?? this.nextId('payments') };
    this.payments.push(row);
    return row;
  }

  insertPaymentReversal(record: Omit<PaymentReversalRecord, 'id'> & { id?: number }): PaymentReversalRecord {
    if (record.originalPaymentId === record.reversalPaymentId) {
      throw new StoreConstraintError('payment_reversals_distinct_payments_check', 'Reversal must be distinct.');
    }
    if (this.paymentReversals.some((r) => r.originalPaymentId === record.originalPaymentId)) {
      throw new StoreConstraintError('payment_reversals_original_payment_idx', 'Already reversed.');
    }
    const row: PaymentReversalRecord = { ...record, id: record.id ?? this.nextId('paymentReversals') };
    this.paymentReversals.push(row);
    return row;
  }

  insertOutboxIdempotent(
    record: Omit<NotificationOutboxRecord, 'id'> & { id?: number }
  ): NotificationOutboxRecord | null {
    const dup = this.notificationOutbox.some(
      (n) => n.organizationId === record.organizationId && n.idempotencyKey === record.idempotencyKey
    );
    if (dup) {
      return null;
    }
    const row: NotificationOutboxRecord = { ...record, id: record.id ?? this.nextId('notificationOutbox') };
    this.notificationOutbox.push(row);
    return row;
  }
}
