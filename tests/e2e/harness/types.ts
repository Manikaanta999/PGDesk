import '../helpers/safeEnv.ts';
import type { AuthenticatedRole, AppUserRole } from '../../../src/lib/authRoles.ts';
import type { InvoiceLineItem, UserNotificationPrefs } from '../../../src/db/schema.ts';

export type { InvoiceLineItem, UserNotificationPrefs };

export type FileStatus = 'PENDING_UPLOAD' | 'READY' | 'DELETED';
export type FileCategory =
  | 'KYC_DOCUMENT'
  | 'PAYMENT_PROOF'
  | 'COMPLAINT_PHOTO'
  | 'PROPERTY_IMAGE'
  | 'PROFILE_AVATAR'
  | 'OTHER';

export type OutboxChannel = 'EMAIL' | 'WHATSAPP' | 'IN_APP';
export type OutboxType =
  | 'RENT_REMINDER'
  | 'INVOICE_ISSUED'
  | 'PAYMENT_RECEIPT'
  | 'COMPLAINT_UPDATE'
  | 'NOTICE_BROADCAST'
  | 'OWNER_INVITATION'
  | 'TENANT_INVITATION'
  | 'AUTH_OTP'
  | 'PASSWORD_RESET'
  | 'SUBSCRIPTION_ALERT';
export type OutboxStatus =
  | 'QUEUED'
  | 'PENDING'
  | 'PROCESSING'
  | 'SENT'
  | 'DELIVERED'
  | 'READ'
  | 'FAILED'
  | 'SKIPPED';

export interface OrganizationRecord {
  id: number;
  name: string;
  slug: string;
  brandColor: string;
  logoUrl: string | null;
  upiId: string;
  upiPayeeName: string;
  gstin: string;
  gstRatePct: number;
  planTier: string;
  subscriptionStatus: string;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  renewalAt: Date | null;
  graceEndsAt: Date | null;
  suspendedAt: Date | null;
  pilotEntitlement: boolean;
  subscriptionUpdatedAt: Date;
  invoiceSeq: number;
  billingDayDefault: number;
  dueDaysAfterInvoice: number;
  lateFeePerDay: number;
  graceDays: number;
  noticePeriodDays: number;
  phone: string;
  email: string;
  address: string;
  bankDetails: string;
  paymentInstructions: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface UserRecord {
  id: number;
  uid: string | null;
  organizationId: number;
  name: string;
  email: string;
  phone: string | null;
  photoUrl: string | null;
  passwordHash: string | null;
  role: AuthenticatedRole;
  assignedPropertyIds: number[];
  isActive: boolean;
  emailVerified: boolean;
  phoneVerified: boolean;
  emailVerificationTokenHash: string | null;
  emailVerificationExpiresAt: Date | null;
  tokenVersion: number;
  lastLoginAt: Date | null;
  notificationPrefs: UserNotificationPrefs;
  pendingEmail: string | null;
  pendingEmailCodeHash: string | null;
  pendingEmailExpiresAt: Date | null;
  pendingEmailFailedAttempts: number;
  pendingEmailLockedUntil: Date | null;
  pendingPhone: string | null;
  pendingPhoneCodeHash: string | null;
  pendingPhoneExpiresAt: Date | null;
  pendingPhoneFailedAttempts: number;
  pendingPhoneLockedUntil: Date | null;
  otpCodeHash: string | null;
  otpExpiresAt: Date | null;
  otpFailedAttempts: number;
  otpLockedUntil: Date | null;
  resetTokenHash: string | null;
  resetTokenExpiresAt: Date | null;
  resetFailedAttempts: number;
  resetLockedUntil: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UserSessionRecord {
  id: number;
  userId: number;
  sessionId: string;
  userAgent: string;
  ipAddress: string;
  createdAt: Date;
  lastSeenAt: Date;
  revokedAt: Date | null;
}

export interface PropertyRecord {
  id: number;
  organizationId: number;
  name: string;
  slug: string;
  address: string;
  locality: string;
  city: string;
  genderType: 'BOYS' | 'GIRLS' | 'COED';
  amenities: string[];
  photos: string[];
  rules: string[];
  contactName: string;
  contactPhone: string;
  description: string;
  isPublic: boolean;
  billingMode: 'FIXED_1ST' | 'JOIN_DATE';
  billingDay: number;
  automationEnabled: boolean;
  logbookActivatedAt: Date | null;
  logbookActivatedByUserId: number | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface FloorRecord {
  id: number;
  organizationId: number;
  propertyId: number;
  name: string;
  floorNumber: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface RoomRecord {
  id: number;
  organizationId: number;
  propertyId: number;
  floorId: number;
  roomNumber: string;
  roomType: 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'DORM';
  isAc: boolean;
  attachedBath: boolean;
  rentPerBed: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface BedRecord {
  id: number;
  organizationId: number;
  propertyId: number;
  floorId: number;
  roomId: number;
  bedLabel: string;
  status: 'VACANT' | 'OCCUPIED' | 'RESERVED' | 'MAINTENANCE';
  monthlyRentOverride: number | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TenantRecord {
  id: number;
  organizationId: number;
  propertyId: number;
  bedId: number | null;
  userId: number | null;
  accountLinkStatus: 'NO_ACCOUNT' | 'ACCOUNT_CREATED' | 'LINK_PENDING' | 'LINKED' | 'LINK_REJECTED';
  linkCodeHash: string | null;
  linkCodeExpiresAt: Date | null;
  linkRequestedByUserId: number | null;
  linkRequestedAt: Date | null;
  linkedAt: Date | null;
  name: string;
  phone: string | null;
  email: string | null;
  emailNotificationConsent: boolean;
  emailNotificationConsentAt: Date | null;
  emailNotificationOptOutAt: Date | null;
  whatsappNotificationConsent: boolean;
  whatsappNotificationConsentAt: Date | null;
  whatsappNotificationOptOutAt: Date | null;
  photoUrl: string | null;
  dateOfBirth: string | null;
  idType: string;
  idNumberMasked: string;
  idDocumentUrl: string | null;
  kycVerifiedStatus: string;
  occupation: string;
  companyOrCollege: string;
  permanentAddress: string;
  emergencyContactName: string;
  emergencyContactRelation: string;
  emergencyContactPhone: string;
  joinDate: string;
  leaveDate: string | null;
  noticeRequestedAt: string | null;
  status: 'ACTIVE' | 'NOTICE' | 'LEFT';
  monthlyRent: number;
  securityDeposit: number;
  depositStatus: 'HELD' | 'PARTIAL_REFUND' | 'REFUNDED' | 'FORFEITED';
  depositDeductions: number;
  depositSettlementNote: string | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface InvitationRecord {
  id: number;
  organizationId: number;
  tenantId: number | null;
  createdByUserId: number | null;
  name: string;
  email: string;
  phone: string | null;
  role: AppUserRole;
  assignedPropertyIds: number[];
  tokenHash: string;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  expiredAt: Date | null;
  createdAt: Date;
}

export interface RateLimitBucketRecord {
  keyHash: string;
  count: number;
  resetAt: Date;
}

export interface InvoiceRecord {
  id: number;
  organizationId: number;
  propertyId: number;
  tenantId: number;
  invoiceNumber: string;
  periodMonth: number;
  periodYear: number;
  periodStart: string;
  periodEnd: string;
  items: InvoiceLineItem[];
  amount: number;
  paidAmount: number;
  source: 'NORMAL' | 'OPENING_BALANCE';
  dueDate: string;
  status: 'PAID' | 'PENDING' | 'UNPAID' | 'OVERDUE' | 'PARTIAL';
  isProRata: boolean;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentRecord {
  id: number;
  organizationId: number;
  invoiceId: number;
  tenantId: number;
  amount: number;
  source: 'NORMAL' | 'HISTORICAL_IMPORT' | 'REVERSAL';
  method: 'CASH' | 'UPI' | 'BANK' | 'ONLINE' | 'UNKNOWN';
  paymentChannelType: 'MANUAL' | 'GATEWAY_CONFIRMED';
  gatewayOrderId: number | null;
  reference: string;
  screenshotUrl: string | null;
  approvalStatus: 'APPROVED' | 'PENDING_APPROVAL' | 'REJECTED';
  paidAt: string;
  recordedByUserId: number | null;
  idempotencyKey: string | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentReversalRecord {
  id: number;
  organizationId: number;
  originalPaymentId: number;
  reversalPaymentId: number;
  reason: string;
  createdByUserId: number;
  createdAt: Date;
}

export interface PaymentGatewayOrderRecord {
  id: number;
  organizationId: number;
  invoiceId: number;
  tenantId: number;
  gateway: 'RAZORPAY';
  gatewayOrderId: string;
  gatewayPaymentId: string | null;
  amountInPaise: number;
  currency: 'INR';
  status: 'CREATED' | 'ATTEMPTED' | 'PAID' | 'FAILED' | 'CANCELLED';
  createdAt: Date;
  updatedAt: Date;
}

export interface ExpenseRecord {
  id: number;
  organizationId: number;
  propertyId: number;
  category:
    | 'ELECTRICITY'
    | 'WATER'
    | 'MAINTENANCE'
    | 'STAFF_SALARY'
    | 'FOOD_KITCHEN'
    | 'INTERNET'
    | 'HOUSEKEEPING'
    | 'OTHER';
  amount: number;
  expenseDate: string;
  vendor: string;
  note: string;
  recordedByUserId: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ComplaintRecord {
  id: number;
  organizationId: number;
  propertyId: number;
  tenantId: number;
  title: string;
  category: 'PLUMBING' | 'ELECTRICAL' | 'WIFI' | 'HOUSEKEEPING' | 'FOOD' | 'SECURITY' | 'OTHER';
  description: string;
  photoUrl: string | null;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED';
  assignedToUserId: number | null;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ComplaintCommentRecord {
  id: number;
  organizationId: number;
  complaintId: number;
  authorUserId: number | null;
  authorName: string;
  authorRole: string;
  body: string;
  createdAt: Date;
}

export interface NoticeRecord {
  id: number;
  organizationId: number;
  propertyId: number | null;
  title: string;
  body: string;
  pinned: boolean;
  createdByUserId: number | null;
  createdByName: string;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface EnquiryRecord {
  id: number;
  organizationId: number;
  propertyId: number;
  name: string;
  phone: string | null;
  email: string | null;
  preferredRoomType: 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'DORM';
  moveInDate: string | null;
  message: string;
  status: 'NEW_ENQUIRY' | 'CONTACTED' | 'APPROVED' | 'REJECTED' | 'CONVERTED_TO_STUDENT';
  source: string;
  notes: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface DailyLogbookEntryRecord {
  id: number;
  organizationId: number;
  propertyId: number;
  entryDate: string;
  shift: 'MORNING' | 'EVENING' | 'NIGHT' | 'GENERAL';
  category: 'CHECK_IN' | 'CHECK_OUT' | 'VISITOR' | 'MAINTENANCE' | 'HANDOVER' | 'INCIDENT' | 'NOTE';
  summary: string;
  details: string | null;
  tenantId: number | null;
  recordedByUserId: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface UploadedFileRecord {
  id: number;
  organizationId: number;
  ownerUserId: number | null;
  tenantId: number | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  provider: 'local_db' | 'local' | 'gcs' | 's3' | 'r2';
  externalUrl: string | null;
  contentBase64: string | null;
  isPrivate: boolean;
  status: FileStatus;
  category: FileCategory;
  expiresAt: Date | null;
  createdAt: Date;
}

export interface NotificationOutboxRecord {
  id: number;
  organizationId: number;
  propertyId: number | null;
  tenantId: number | null;
  invoiceId: number | null;
  channel: OutboxChannel;
  notificationType: OutboxType;
  idempotencyKey: string;
  recipient: string | null;
  payload: Record<string, unknown>;
  payloadJson: Record<string, unknown> | null;
  status: OutboxStatus;
  attemptCount: number;
  nextAttemptAt: Date;
  providerMessageId: string | null;
  sentAt: Date | null;
  deliveredAt: Date | null;
  readAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface InAppNotificationRecord {
  id: number;
  organizationId: number;
  userId: number;
  tenantId: number | null;
  outboxId: number | null;
  type: OutboxType;
  title: string;
  body: string;
  status: 'UNREAD' | 'READ';
  linkUrl: string | null;
  createdAt: Date;
  readAt: Date | null;
}

export interface MoveOutRequestRecord {
  id: number;
  organizationId: number;
  propertyId: number;
  tenantId: number;
  requestedLeaveDate: string;
  reason: string;
  notes: string;
  status: 'SUBMITTED' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED';
  ownerNote: string;
  reviewedByUserId: number | null;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuditLogRecord {
  id: number;
  organizationId: number;
  actorUserId: number | null;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export interface HarnessFlags {
  subscriptionsEnabled: boolean;
  emailVerificationEnabled: boolean;
  smsOtpEnabled: boolean;
  passwordResetEmailEnabled: boolean;
  demoModeEnabled: boolean;
  storageProvider: 'local_db' | 'local' | 'r2';
  razorpayConfigured: boolean;
  resendConfigured: boolean;
  whatsappConfigured: boolean;
  isProductionEnv: boolean;
  f2MaxAttempts: number;
  f2CooldownMs: number;
}

export interface HarnessCapabilities {
  inProcess: boolean;
  fakeClock: boolean;
  runtimeFlags: boolean;
  providerSpies: boolean;
  directStoreAccess: boolean;
}

export type LoginActorRole = 'admin' | 'owner' | 'manager' | 'tenant' | 'ownerB' | 'tenantUnlinked';
