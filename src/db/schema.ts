import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  bigint,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export type AccountTier = 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE';

export interface RoomPricingSummaryItem {
  sharingType: 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'DORM';
  monthlyRent: number;
  acAvailable: boolean;
  vacantBeds?: number;
}
import type { WrappedDataKey } from '../lib/encryption.ts';
import type { OrganizationPaymentMethod } from '../lib/upiPayment.ts';

export interface WhatsAppAutomationTriggers {
  rentReminder: boolean;
  paymentReceipt: boolean;
  overdueReminder: boolean;
  proofRejectedOrReversed: boolean;
  tenantInvite: boolean;
}

export const DEFAULT_WHATSAPP_AUTOMATION_TRIGGERS: WhatsAppAutomationTriggers = {
  rentReminder: true,
  paymentReceipt: true,
  overdueReminder: true,
  proofRejectedOrReversed: true,
  tenantInvite: false,
};

export const userRoleEnum = pgEnum('user_role', ['ADMIN', 'OWNER', 'MANAGER', 'TENANT']);
export const accountLinkStatusEnum = pgEnum('account_link_status', [
  'NO_ACCOUNT',
  'ACCOUNT_CREATED',
  'LINK_PENDING',
  'LINKED',
  'LINK_REJECTED',
]);
export const genderTypeEnum = pgEnum('gender_type', ['BOYS', 'GIRLS', 'COED']);
export const billingModeEnum = pgEnum('billing_mode', ['FIXED_1ST', 'JOIN_DATE']);
export const roomTypeEnum = pgEnum('room_type', ['SINGLE', 'DOUBLE', 'TRIPLE', 'DORM']);
export const bedStatusEnum = pgEnum('bed_status', ['VACANT', 'OCCUPIED', 'RESERVED', 'MAINTENANCE']);
export const tenantStatusEnum = pgEnum('tenant_status', ['ACTIVE', 'NOTICE', 'LEFT']);
export const depositStatusEnum = pgEnum('deposit_status', [
  'HELD',
  'PARTIAL_REFUND',
  'REFUNDED',
  'FORFEITED',
]);
export const invoiceStatusEnum = pgEnum('invoice_status', ['PAID', 'PENDING', 'UNPAID', 'OVERDUE', 'PARTIAL']);
export const paymentMethodEnum = pgEnum('payment_method', ['CASH', 'UPI', 'BANK', 'ONLINE', 'UNKNOWN']);
export const paymentApprovalEnum = pgEnum('payment_approval_status', [
  'APPROVED',
  'PENDING_APPROVAL',
  'REJECTED',
]);
export const studentConfirmationEnum = pgEnum('student_confirmation_status', [
  'PENDING',
  'CONFIRMED',
  'AUTO_CONFIRMED',
  'DISPUTED',
]);
export const expenseCategoryEnum = pgEnum('expense_category', [
  'ELECTRICITY',
  'WATER',
  'MAINTENANCE',
  'STAFF_SALARY',
  'FOOD_KITCHEN',
  'INTERNET',
  'HOUSEKEEPING',
  'OTHER',
]);
export const complaintCategoryEnum = pgEnum('complaint_category', [
  'PLUMBING',
  'ELECTRICAL',
  'WIFI',
  'HOUSEKEEPING',
  'FOOD',
  'SECURITY',
  'OTHER',
]);
export const complaintPriorityEnum = pgEnum('complaint_priority', ['LOW', 'MEDIUM', 'HIGH', 'URGENT']);
export const complaintStatusEnum = pgEnum('complaint_status', ['OPEN', 'IN_PROGRESS', 'RESOLVED']);
export const enquiryStatusEnum = pgEnum('enquiry_status', [
  'NEW_ENQUIRY',
  'CONTACTED',
  'APPROVED',
  'REJECTED',
  'CONVERTED_TO_STUDENT',
]);

export interface InvoiceLineItem {
  label: string;
  type: 'RENT' | 'ELECTRICITY' | 'FOOD' | 'LATE_FEE' | 'OTHER';
  amount: number;
}

export interface UserNotificationPrefs {
  hostelNotices: boolean;
  rentReminders: boolean;
  complaintUpdates: boolean;
  securityAlerts: boolean;
}

export const DEFAULT_NOTIFICATION_PREFS: UserNotificationPrefs = {
  hostelNotices: true,
  rentReminders: true,
  complaintUpdates: true,
  securityAlerts: true,
};

export const organizations = pgTable(
  'organizations',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    brandColor: text('brand_color').notNull().default('#0F766E'),
    logoUrl: text('logo_url'),
    upiId: text('upi_id').notNull().default('pgdesk@okicici'),
    upiPayeeName: text('upi_payee_name').notNull().default('PGDesk Residences'),
    gstin: text('gstin').notNull().default(''),
    gstRatePct: integer('gst_rate_pct').notNull().default(0),
    planTier: text('plan_tier').notNull().default('GROWTH'),
    accountTier: text('account_tier').notNull().default('LISTING_AND_SOFTWARE'),
    subscriptionStatus: text('subscription_status').notNull().default('PILOT'),
    commercialClassification: text('commercial_classification').notNull().default('UNCLASSIFIED'),
    onboardingIdempotencyKey: text('onboarding_idempotency_key'),
    trialStartedAt: timestamp('trial_started_at'),
    trialEndsAt: timestamp('trial_ends_at'),
    pilotEntitlement: boolean('pilot_entitlement').notNull().default(true),
    subscriptionUpdatedAt: timestamp('subscription_updated_at').defaultNow().notNull(),
    renewalAt: timestamp('renewal_at'),
    graceEndsAt: timestamp('grace_ends_at'),
    suspendedAt: timestamp('suspended_at'),
    invoiceSeq: integer('invoice_seq').notNull().default(1),
    billingDayDefault: integer('billing_day_default').notNull().default(1),
    dueDaysAfterInvoice: integer('due_days_after_invoice').notNull().default(5),
    lateFeePerDay: integer('late_fee_per_day').notNull().default(100),
    graceDays: integer('grace_days').notNull().default(3),
    noticePeriodDays: integer('notice_period_days').notNull().default(30),
    phone: text('phone').notNull().default('+91 98450 11223'),
    email: text('email').notNull().default('ops@pgdesk.in'),
    address: text('address').notNull().default('Bengaluru, Karnataka'),
    bankDetails: text('bank_details').notNull().default(''),
    paymentMethods: jsonb('payment_methods').$type<OrganizationPaymentMethod[]>().notNull().default([]),
    paymentInstructions: text('payment_instructions').notNull().default(''),
    defaultTenantInviteChannel: text('default_tenant_invite_channel').notNull().default('WHATSAPP'),
    whatsappAutomationEnabled: boolean('whatsapp_automation_enabled').notNull().default(false),
    whatsappAutomationTriggers: jsonb('whatsapp_automation_triggers')
      .$type<WhatsAppAutomationTriggers>()
      .notNull()
      .default(DEFAULT_WHATSAPP_AUTOMATION_TRIGGERS),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('organizations_slug_idx').on(table.slug),
    uniqueIndex('organizations_onboarding_idempotency_idx').on(table.onboardingIdempotencyKey),
    check('organizations_commercial_classification_check', sql`${table.commercialClassification} IN ('CUSTOMER', 'PILOT', 'DEMO', 'INTERNAL', 'TEST', 'UNCLASSIFIED')`),
    check(
      'organizations_account_tier_check',
      sql`${table.accountTier} IN ('LISTING_ONLY', 'LISTING_AND_SOFTWARE')`
    ),
    check(
      'organizations_subscription_status_check',
      sql`${table.subscriptionStatus} IN ('TRIALING', 'PILOT', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED')`
    ),
    check(
      'organizations_trial_window_check',
      sql`${table.subscriptionStatus} <> 'TRIALING' OR (${table.trialStartedAt} IS NOT NULL AND ${table.trialEndsAt} > ${table.trialStartedAt})`
    ),
    check(
      'organizations_pilot_entitlement_check',
      sql`NOT ${table.pilotEntitlement} OR ${table.subscriptionStatus} = 'PILOT'`
    ),
    check(
      'organizations_default_tenant_invite_channel_check',
      sql`${table.defaultTenantInviteChannel} IN ('WHATSAPP', 'EMAIL', 'BOTH')`
    ),
  ]
);

export const standardCustomerCohortCounters = pgTable(
  'standard_customer_cohort_counters',
  {
    cohortKey: text('cohort_key').primaryKey(),
    lastPosition: integer('last_position').notNull().default(0),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('standard_customer_cohort_counter_key_check', sql`${table.cohortKey} = 'STANDARD'`),
    check('standard_customer_cohort_counter_position_check', sql`${table.lastPosition} >= 0`),
  ]
);

export const organizationStandardCohorts = pgTable(
  'organization_standard_cohorts',
  {
    organizationId: integer('organization_id').primaryKey().references(() => organizations.id, { onDelete: 'restrict' }),
    cohortPosition: integer('cohort_position').notNull(),
    assignedPlatformFeePaise: bigint('assigned_platform_fee_paise', { mode: 'bigint' }).notNull(),
    assignedAt: timestamp('assigned_at').notNull(),
    assignmentEvent: text('assignment_event').notNull(),
    pricingPolicyVersion: text('pricing_policy_version').notNull(),
  },
  (table) => [
    check('organization_standard_cohort_position_check', sql`${table.cohortPosition} > 0`),
    check('organization_standard_cohort_fee_check', sql`${table.assignedPlatformFeePaise} IN (5000, 10000)`),
    check('organization_standard_cohort_event_check', sql`${table.assignmentEvent} IN ('OWNER_ACCOUNT_ACTIVATED', 'PILOT_CONVERTED_TO_CUSTOMER')`),
    uniqueIndex('organization_standard_cohort_position_idx').on(table.cohortPosition),
    index('organization_standard_cohort_assigned_idx').on(table.assignedAt),
  ]
);

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').unique(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    name: text('name').notNull(),
    email: text('email'),
    phone: text('phone'),
    photoUrl: text('photo_url'),
    passwordHash: text('password_hash'),
    role: userRoleEnum('role').notNull().default('OWNER'),
    assignedPropertyIds: jsonb('assigned_property_ids').$type<number[]>().notNull().default([]),
    isActive: boolean('is_active').notNull().default(true),
    emailVerified: boolean('email_verified').notNull().default(true),
    phoneVerified: boolean('phone_verified').notNull().default(false),
    emailVerificationTokenHash: text('email_verification_token_hash'),
    emailVerificationExpiresAt: timestamp('email_verification_expires_at'),
    tokenVersion: integer('token_version').notNull().default(1),
    lastLoginAt: timestamp('last_login_at'),
    notificationPrefs: jsonb('notification_prefs')
      .$type<UserNotificationPrefs>()
      .notNull()
      .default(DEFAULT_NOTIFICATION_PREFS),
    pendingEmail: text('pending_email'),
    pendingEmailCodeHash: text('pending_email_code_hash'),
    pendingEmailExpiresAt: timestamp('pending_email_expires_at'),
    pendingPhone: text('pending_phone'),
    pendingPhoneCodeHash: text('pending_phone_code_hash'),
    pendingPhoneExpiresAt: timestamp('pending_phone_expires_at'),
    otpCodeHash: text('otp_code_hash'),
    otpExpiresAt: timestamp('otp_expires_at'),
    otpFailedAttempts: integer('otp_failed_attempts').notNull().default(0),
    otpLockedUntil: timestamp('otp_locked_until'),
    resetTokenHash: text('reset_token_hash'),
    resetTokenExpiresAt: timestamp('reset_token_expires_at'),
    resetFailedAttempts: integer('reset_failed_attempts').notNull().default(0),
    resetLockedUntil: timestamp('reset_locked_until'),
    pendingEmailFailedAttempts: integer('pending_email_failed_attempts').notNull().default(0),
    pendingEmailLockedUntil: timestamp('pending_email_locked_until'),
    pendingPhoneFailedAttempts: integer('pending_phone_failed_attempts').notNull().default(0),
    pendingPhoneLockedUntil: timestamp('pending_phone_locked_until'),
    deleteAccountCodeHash: text('delete_account_code_hash'),
    deleteAccountExpiresAt: timestamp('delete_account_expires_at'),
    deleteAccountFailedAttempts: integer('delete_account_failed_attempts').notNull().default(0),
    deleteAccountLockedUntil: timestamp('delete_account_locked_until'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('users_org_idx').on(table.organizationId),
    uniqueIndex('users_email_idx').on(table.email).where(sql`${table.email} IS NOT NULL`),
    uniqueIndex('users_lower_email_unique_idx')
      .on(sql`lower(trim(${table.email}))`)
      .where(sql`${table.email} IS NOT NULL`),
    index('users_phone_idx').on(table.phone),
    uniqueIndex('users_active_phone_unique_idx')
      .on(table.phone)
      .where(sql`${table.phone} IS NOT NULL AND ${table.isActive} = true`),
    check(
      'users_email_or_phone_check',
      sql`${table.email} IS NOT NULL OR ${table.phone} IS NOT NULL`
    ),
  ]
);

export const userSessions = pgTable(
  'user_sessions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    sessionId: text('session_id').notNull(),
    userAgent: text('user_agent').notNull().default('Web Browser'),
    ipAddress: text('ip_address').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    lastSeenAt: timestamp('last_seen_at').defaultNow().notNull(),
    revokedAt: timestamp('revoked_at'),
  },
  (table) => [
    index('user_sessions_user_idx').on(table.userId),
    uniqueIndex('user_sessions_sid_idx').on(table.sessionId),
  ]
);

export const properties = pgTable(
  'properties',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    address: text('address').notNull(),
    locality: text('locality').notNull().default('Koramangala'),
    city: text('city').notNull(),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    nearbyLandmarks: jsonb('nearby_landmarks').$type<string[]>().notNull().default([]),
    roomPricingSummary: jsonb('room_pricing_summary').$type<RoomPricingSummaryItem[]>().notNull().default([]),
    genderType: genderTypeEnum('gender_type').notNull().default('BOYS'),
    amenities: jsonb('amenities').$type<string[]>().notNull().default([]),
    photos: jsonb('photos').$type<string[]>().notNull().default([]),
    rules: jsonb('rules').$type<string[]>().notNull().default([]),
    contactName: text('contact_name').notNull().default('Property Manager'),
    contactPhone: text('contact_phone').notNull(),
    description: text('description').notNull().default(''),
    isPublic: boolean('is_public').notNull().default(true),
    billingMode: billingModeEnum('billing_mode').notNull().default('FIXED_1ST'),
    billingDay: integer('billing_day').notNull().default(1),
    automationEnabled: boolean('automation_enabled').notNull().default(false),
    selfRegistrationEnabled: boolean('self_registration_enabled').notNull().default(false),
    joinCode: text('join_code'),
    recordStatus: text('record_status').notNull().default('ACTIVE'),
    listingOrigin: text('listing_origin').notNull().default('OWNER_CREATED'),
    ownerClaimStatus: text('owner_claim_status').notNull().default('CLAIMED'),
    ownerConfiguredAt: timestamp('owner_configured_at'),
    logbookActivatedAt: timestamp('logbook_activated_at'),
    logbookActivatedByUserId: integer('logbook_activated_by_user_id').references(() => users.id),
    idempotencyKey: text('idempotency_key'),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('properties_slug_idx').on(table.slug),
    uniqueIndex('properties_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
    uniqueIndex('properties_org_active_name_city_unique_idx')
      .on(table.organizationId, sql`lower(trim(${table.name}))`, sql`lower(trim(${table.city}))`)
      .where(sql`${table.deletedAt} IS NULL AND ${table.recordStatus} = 'ACTIVE'`),
    uniqueIndex('properties_active_name_city_locality_unique_idx')
      .on(
        sql`lower(trim(${table.name}))`,
        sql`lower(trim(${table.city}))`,
        sql`lower(trim(${table.locality}))`
      )
      .where(sql`${table.deletedAt} IS NULL AND ${table.recordStatus} = 'ACTIVE'`),
    index('properties_org_idx').on(table.organizationId),
    index('properties_record_status_idx').on(table.recordStatus),
    check(
      'properties_record_status_check',
      sql`${table.recordStatus} IN ('ACTIVE', 'ARCHIVED')`
    ),
    check(
      'properties_listing_origin_check',
      sql`${table.listingOrigin} IN ('OWNER_CREATED', 'ADMIN_CURATED')`
    ),
    check(
      'properties_owner_claim_status_check',
      sql`${table.ownerClaimStatus} IN ('UNCLAIMED', 'CLAIMED', 'CONFIGURED')`
    ),
    check(
      'properties_latitude_check',
      sql`${table.latitude} IS NULL OR (${table.latitude} >= -90 AND ${table.latitude} <= 90)`
    ),
    check(
      'properties_longitude_check',
      sql`${table.longitude} IS NULL OR (${table.longitude} >= -180 AND ${table.longitude} <= 180)`
    ),
    check(
      'properties_automation_activation_check',
      sql`NOT ${table.automationEnabled} OR (${table.logbookActivatedAt} IS NOT NULL AND ${table.logbookActivatedByUserId} IS NOT NULL)`
    ),
    check(
      'properties_join_code_check',
      sql`${table.joinCode} IS NULL OR ${table.joinCode} ~ '^[0-9]{4}$'`
    ),
  ]
);

export const floors = pgTable(
  'floors',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id')
      .references(() => properties.id)
      .notNull(),
    name: text('name').notNull(),
    floorNumber: integer('floor_number').notNull().default(1),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('floors_org_idx').on(table.organizationId),
    index('floors_property_idx').on(table.propertyId),
    uniqueIndex('floors_property_number_unique_idx').on(table.propertyId, table.floorNumber),
    uniqueIndex('floors_property_name_unique_idx').on(
      table.propertyId,
      sql`lower(trim(${table.name}))`
    ),
  ]
);

export const rooms = pgTable(
  'rooms',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id')
      .references(() => properties.id)
      .notNull(),
    floorId: integer('floor_id')
      .references(() => floors.id)
      .notNull(),
    roomNumber: text('room_number').notNull(),
    roomCategory: text('room_category').notNull().default('RENTABLE'),
    managementPurpose: text('management_purpose'),
    managementNote: text('management_note'),
    roomType: roomTypeEnum('room_type').notNull().default('DOUBLE'),
    isAc: boolean('is_ac').notNull().default(false),
    attachedBath: boolean('attached_bath').notNull().default(true),
    rentPerBed: integer('rent_per_bed').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('rooms_org_idx').on(table.organizationId),
    index('rooms_property_idx').on(table.propertyId),
    index('rooms_floor_idx').on(table.floorId),
    index('rooms_category_idx').on(table.roomCategory),
    uniqueIndex('rooms_property_number_unique_idx').on(
      table.propertyId,
      sql`lower(trim(${table.roomNumber}))`
    ),
    check('rooms_category_check', sql`${table.roomCategory} IN ('RENTABLE', 'MANAGEMENT')`),
    check(
      'rooms_management_purpose_check',
      sql`${table.managementPurpose} IS NULL OR ${table.managementPurpose} IN ('OWNER_STAY', 'WARDEN_STAFF', 'OFFICE', 'STORE', 'OTHER')`
    ),
    check('rooms_rent_per_bed_check', sql`${table.rentPerBed} >= 0`),
  ]
);

export const beds = pgTable(
  'beds',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id')
      .references(() => properties.id)
      .notNull(),
    floorId: integer('floor_id')
      .references(() => floors.id)
      .notNull(),
    roomId: integer('room_id')
      .references(() => rooms.id)
      .notNull(),
    bedLabel: text('bed_label').notNull(),
    status: bedStatusEnum('status').notNull().default('VACANT'),
    monthlyRentOverride: integer('monthly_rent_override'),
    notes: text('notes'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('beds_org_idx').on(table.organizationId),
    index('beds_property_idx').on(table.propertyId),
    index('beds_room_idx').on(table.roomId),
    index('beds_status_idx').on(table.status),
    uniqueIndex('beds_room_label_idx').on(table.roomId, table.bedLabel),
    uniqueIndex('beds_room_norm_label_unique_idx').on(
      table.roomId,
      sql`lower(trim(${table.bedLabel}))`
    ),
  ]
);

export const tenants = pgTable(
  'tenants',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id')
      .references(() => properties.id)
      .notNull(),
    bedId: integer('bed_id').references(() => beds.id),
    userId: integer('user_id').references(() => users.id),
    accountLinkStatus: accountLinkStatusEnum('account_link_status').notNull().default('NO_ACCOUNT'),
    linkCodeHash: text('link_code_hash'),
    linkCodeExpiresAt: timestamp('link_code_expires_at'),
    linkRequestedByUserId: integer('link_requested_by_user_id').references(() => users.id),
    linkRequestedAt: timestamp('link_requested_at'),
    linkedAt: timestamp('linked_at'),
    name: text('name').notNull(),
    phone: text('phone'),
    email: text('email'),
    emailNotificationConsent: boolean('email_notification_consent').notNull().default(false),
    emailNotificationConsentAt: timestamp('email_notification_consent_at'),
    emailNotificationOptOutAt: timestamp('email_notification_opt_out_at'),
    whatsappNotificationConsent: boolean('whatsapp_notification_consent').notNull().default(false),
    whatsappNotificationConsentAt: timestamp('whatsapp_notification_consent_at'),
    whatsappNotificationOptOutAt: timestamp('whatsapp_notification_opt_out_at'),
    photoUrl: text('photo_url'),
    dateOfBirth: text('date_of_birth'),
    idType: text('id_type').notNull().default('Aadhaar'),
    idNumberMasked: text('id_number_masked').notNull().default(''),
    idDocumentUrl: text('id_document_url'),
    kycVerifiedStatus: text('kyc_verified_status').notNull().default('PENDING'),
    occupation: text('occupation').notNull().default('Software Engineer'),
    companyOrCollege: text('company_or_college').notNull().default(''),
    permanentAddress: text('permanent_address').notNull().default(''),
    emergencyContactName: text('emergency_contact_name').notNull().default(''),
    emergencyContactRelation: text('emergency_contact_relation').notNull().default(''),
    emergencyContactPhone: text('emergency_contact_phone').notNull().default(''),
    joinDate: text('join_date').notNull(), // YYYY-MM-DD
    leaveDate: text('leave_date'), // YYYY-MM-DD
    noticeRequestedAt: text('notice_requested_at'),
    status: tenantStatusEnum('status').notNull().default('ACTIVE'),
    recordSource: text('record_source').notNull().default('LIVE'),
    historicalRoomNumber: text('historical_room_number'),
    historicalBedLabel: text('historical_bed_label'),
    notes: text('notes'),
    historicalPaymentNotes: text('historical_payment_notes'),
    monthlyRent: integer('monthly_rent'),
    securityDeposit: integer('security_deposit').notNull().default(0),
    depositStatus: depositStatusEnum('deposit_status').notNull().default('HELD'),
    depositDeductions: integer('deposit_deductions').notNull().default(0),
    depositSettlementNote: text('deposit_settlement_note'),
    idempotencyKey: text('idempotency_key'),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('tenants_org_idx').on(table.organizationId),
    index('tenants_property_idx').on(table.propertyId),
    index('tenants_bed_idx').on(table.bedId),
    index('tenants_status_idx').on(table.status),
    index('tenants_record_source_idx').on(table.recordSource),
    index('tenants_user_idx').on(table.userId),
    index('tenants_link_status_idx').on(table.accountLinkStatus),
    uniqueIndex('tenants_id_org_idx').on(table.id, table.organizationId),
    uniqueIndex('tenants_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
    uniqueIndex('tenants_active_bed_idx')
      .on(table.bedId)
      .where(
        sql`${table.bedId} IS NOT NULL AND ${table.deletedAt} IS NULL AND ${table.status} IN ('ACTIVE', 'NOTICE')`
      ),
    uniqueIndex('tenants_active_property_phone_unique_idx')
      .on(
        table.propertyId,
        sql`right(regexp_replace(coalesce(${table.phone}, ''), '\\D', '', 'g'), 10)`
      )
      .where(
        sql`${table.deletedAt} IS NULL AND ${table.status} IN ('ACTIVE', 'NOTICE') AND length(regexp_replace(coalesce(${table.phone}, ''), '\\D', '', 'g')) >= 10`
      ),
    uniqueIndex('tenants_active_user_unique_idx')
      .on(table.userId)
      .where(
        sql`${table.userId} IS NOT NULL AND ${table.deletedAt} IS NULL AND ${table.status} IN ('ACTIVE', 'NOTICE')`
      ),
    check(
      'tenants_record_source_check',
      sql`${table.recordSource} IN ('LIVE', 'HISTORICAL_IMPORT')`
    ),
    check(
      'tenants_monthly_rent_check',
      sql`${table.monthlyRent} IS NULL OR ${table.monthlyRent} >= 0`
    ),
    check(
      'tenants_historical_record_check',
      sql`${table.recordSource} <> 'HISTORICAL_IMPORT' OR (${table.status} = 'LEFT' AND ${table.bedId} IS NULL AND ${table.emailNotificationConsent} = false AND ${table.whatsappNotificationConsent} = false)`
    ),
    check(
      'tenants_email_notification_consent_check',
      sql`NOT ${table.emailNotificationConsent} OR (${table.emailNotificationConsentAt} IS NOT NULL AND ${table.emailNotificationOptOutAt} IS NULL)`
    ),
    check(
      'tenants_whatsapp_notification_consent_check',
      sql`NOT ${table.whatsappNotificationConsent} OR (${table.whatsappNotificationConsentAt} IS NOT NULL AND ${table.whatsappNotificationOptOutAt} IS NULL)`
    ),
  ]
);

export const pendingRegistrations = pgTable(
  'pending_registrations',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id')
      .references(() => properties.id)
      .notNull(),
    roomId: integer('room_id').references(() => rooms.id),
    preferredBedId: integer('preferred_bed_id').references(() => beds.id),
    name: text('name').notNull(),
    phone: text('phone').notNull(),
    email: text('email'),
    collegeOrWorkplace: text('college_or_workplace'),
    joiningMonth: text('joining_month'),
    passwordHash: text('password_hash'),
    googleUid: text('google_uid'),
    googleEmail: text('google_email'),
    status: text('status').notNull().default('PENDING'),
    rejectionReason: text('rejection_reason'),
    reviewedByUserId: integer('reviewed_by_user_id').references(() => users.id),
    reviewedAt: timestamp('reviewed_at'),
    approvedTenantId: integer('approved_tenant_id').references(() => tenants.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('pending_registrations_org_idx').on(table.organizationId),
    index('pending_registrations_prop_status_room_idx').on(
      table.propertyId,
      table.status,
      table.roomId
    ),
    uniqueIndex('pending_registrations_prop_phone_pending_idx')
      .on(table.propertyId, table.phone)
      .where(sql`${table.status} = 'PENDING'`),
    check(
      'pending_registrations_status_check',
      sql`${table.status} IN ('PENDING', 'APPROVED', 'REJECTED')`
    ),
    check(
      'pending_registrations_credential_check',
      sql`${table.passwordHash} IS NOT NULL OR ${table.googleUid} IS NOT NULL`
    ),
  ]
);

export const invitations = pgTable(
  'invitations',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    tenantId: integer('tenant_id'),
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    name: text('name').notNull(),
    email: text('email'),
    phone: text('phone'),
    deliveryChannel: text('delivery_channel').notNull().default('EMAIL'),
    role: userRoleEnum('role').notNull(),
    assignedPropertyIds: jsonb('assigned_property_ids').$type<number[]>().notNull().default([]),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    acceptedAt: timestamp('accepted_at'),
    revokedAt: timestamp('revoked_at'),
    expiredAt: timestamp('expired_at'),
    idempotencyKey: text('idempotency_key'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'invitations_tenant_org_fk',
      columns: [table.tenantId, table.organizationId],
      foreignColumns: [tenants.id, tenants.organizationId],
    }),
    check(
      'invitations_role_scope_check',
      sql`${table.role} IN ('OWNER', 'MANAGER', 'TENANT') AND ((${table.role} = 'TENANT') = (${table.tenantId} IS NOT NULL))`
    ),
    check(
      'invitations_delivery_channel_check',
      sql`${table.deliveryChannel} IN ('WHATSAPP', 'EMAIL', 'BOTH', 'LINK_ONLY')`
    ),
    check(
      'invitations_contact_required_check',
      sql`${table.email} IS NOT NULL OR ${table.phone} IS NOT NULL`
    ),
    uniqueIndex('invitations_token_hash_idx').on(table.tokenHash),
    uniqueIndex('invitations_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
    uniqueIndex('invitations_active_org_email_role_unique_idx')
      .on(table.organizationId, sql`lower(trim(${table.email}))`, table.role)
      .where(sql`${table.email} IS NOT NULL AND ${table.acceptedAt} IS NULL AND ${table.revokedAt} IS NULL AND ${table.expiredAt} IS NULL`),
    uniqueIndex('invitations_active_tenant_unique_idx')
      .on(table.organizationId, table.tenantId)
      .where(
        sql`${table.tenantId} IS NOT NULL AND ${table.acceptedAt} IS NULL AND ${table.revokedAt} IS NULL AND ${table.expiredAt} IS NULL`
      ),
    index('invitations_org_idx').on(table.organizationId),
    index('invitations_tenant_idx').on(table.tenantId),
    index('invitations_expires_idx').on(table.expiresAt),
  ]
);

export const rateLimitBuckets = pgTable(
  'rate_limit_buckets',
  {
    keyHash: text('key_hash').primaryKey(),
    count: integer('count').notNull(),
    resetAt: timestamp('reset_at').notNull(),
  },
  (table) => [index('rate_limit_buckets_reset_at_idx').on(table.resetAt)]
);

export const invoices = pgTable(
  'invoices',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id')
      .references(() => properties.id)
      .notNull(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    invoiceNumber: text('invoice_number').notNull(),
    periodMonth: integer('period_month').notNull(),
    periodYear: integer('period_year').notNull(),
    periodStart: text('period_start').notNull(),
    periodEnd: text('period_end').notNull(),
    items: jsonb('items').$type<InvoiceLineItem[]>().notNull().default([]),
    amount: integer('amount').notNull(),
    paidAmount: integer('paid_amount').notNull().default(0),
    source: text('source').notNull().default('NORMAL'),
    isHistoricalImport: boolean('is_historical_import').notNull().default(false),
    originalRentAmount: integer('original_rent_amount'),
    dueDate: text('due_date').notNull(), // YYYY-MM-DD
    status: invoiceStatusEnum('status').notNull().default('UNPAID'),
    isProRata: boolean('is_pro_rata').notNull().default(false),
    notes: text('notes'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('invoices_source_check', sql`${table.source} IN ('NORMAL', 'OPENING_BALANCE', 'HISTORICAL_ARREAR')`),
    uniqueIndex('invoices_number_idx').on(table.organizationId, table.invoiceNumber),
    index('invoices_org_idx').on(table.organizationId),
    index('invoices_tenant_idx').on(table.tenantId),
    index('invoices_property_idx').on(table.propertyId),
    index('invoices_status_idx').on(table.status),
    index('invoices_period_idx').on(table.periodYear, table.periodMonth),
    uniqueIndex('invoices_tenant_period_monthly_idx')
      .on(table.tenantId, table.periodYear, table.periodMonth)
      .where(sql`${table.source} IN ('NORMAL', 'HISTORICAL_ARREAR')`),
  ]
);

export const paymentGatewayOrders = pgTable(
  'payment_gateway_orders',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    invoiceId: integer('invoice_id')
      .references(() => invoices.id)
      .notNull(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    gateway: text('gateway').notNull().default('RAZORPAY'),
    gatewayOrderId: text('gateway_order_id').notNull(),
    gatewayPaymentId: text('gateway_payment_id'),
    amountInPaise: integer('amount_in_paise').notNull(),
    currency: text('currency').notNull().default('INR'),
    status: text('status').notNull().default('CREATED'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('payment_gateway_orders_gateway_check', sql`${table.gateway} IN ('RAZORPAY')`),
    check('payment_gateway_orders_amount_check', sql`${table.amountInPaise} > 0`),
    check(
      'payment_gateway_orders_status_check',
      sql`${table.status} IN ('CREATED', 'ATTEMPTED', 'PAID', 'FAILED', 'CANCELLED')`
    ),
    uniqueIndex('payment_gateway_orders_gateway_order_idx').on(table.gateway, table.gatewayOrderId),
    index('payment_gateway_orders_org_idx').on(table.organizationId),
    index('payment_gateway_orders_invoice_idx').on(table.invoiceId),
    index('payment_gateway_orders_tenant_idx').on(table.tenantId),
  ]
);

export const payments = pgTable(
  'payments',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    invoiceId: integer('invoice_id')
      .references(() => invoices.id)
      .notNull(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    amount: integer('amount').notNull(),
    source: text('source').notNull().default('NORMAL'),
    method: paymentMethodEnum('method').notNull().default('UPI'),
    reference: text('reference').notNull().default(''),
    screenshotUrl: text('screenshot_url'),
    screenshotSha256: text('screenshot_sha256'),
    approvalStatus: paymentApprovalEnum('approval_status').notNull().default('APPROVED'),
    paidAt: text('paid_at').notNull(), // YYYY-MM-DD
    recordedByUserId: integer('recorded_by_user_id').references(() => users.id),
    paymentChannelType: text('payment_channel_type').notNull().default('MANUAL'),
    gatewayOrderId: integer('gateway_order_id').references(() => paymentGatewayOrders.id),
    idempotencyKey: text('idempotency_key'),
    notes: text('notes'),
    studentConfirmationStatus: studentConfirmationEnum('student_confirmation_status')
      .notNull()
      .default('PENDING'),
    studentConfirmedAt: timestamp('student_confirmed_at'),
    studentConfirmationMethod: text('student_confirmation_method'),
    studentSignatureUrl: text('student_signature_url'),
    studentDisputeReason: text('student_dispute_reason'),
    studentDisputedAt: timestamp('student_disputed_at'),
    confirmationTokenHash: text('confirmation_token_hash'),
    confirmationTokenExpiresAt: timestamp('confirmation_token_expires_at'),
    rejectionReason: text('rejection_reason'),
    ocrExtractedAmount: integer('ocr_extracted_amount'),
    ocrConfidence: text('ocr_confidence'),
    amountMismatchFlag: boolean('amount_mismatch_flag').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('payments_source_check', sql`${table.source} IN ('NORMAL', 'HISTORICAL_IMPORT', 'REVERSAL')`),
    check('payments_reversal_amount_check', sql`${table.source} <> 'REVERSAL' OR ${table.amount} < 0`),
    check('payments_channel_type_check', sql`${table.paymentChannelType} IN ('MANUAL', 'GATEWAY_CONFIRMED')`),
    check(
      'payments_student_confirmation_method_check',
      sql`${table.studentConfirmationMethod} IS NULL OR ${table.studentConfirmationMethod} IN ('AUTO_STUDENT_SUBMITTED', 'DESK_SIGNATURE', 'IN_APP_TAP', 'WHATSAPP_LINK', 'AUTO_72H', 'OWNER_RESOLVED')`
    ),
    check(
      'payments_ocr_confidence_check',
      sql`${table.ocrConfidence} IS NULL OR ${table.ocrConfidence} IN ('HIGH', 'MEDIUM', 'LOW', 'NONE')`
    ),
    index('payments_org_idx').on(table.organizationId),
    index('payments_invoice_idx').on(table.invoiceId),
    index('payments_tenant_idx').on(table.tenantId),
    index('payments_approval_idx').on(table.approvalStatus),
    index('payments_student_confirmation_idx').on(table.studentConfirmationStatus),
    index('payments_gateway_order_idx').on(table.gatewayOrderId),
    uniqueIndex('payments_confirmation_token_hash_idx')
      .on(table.confirmationTokenHash)
      .where(sql`${table.confirmationTokenHash} IS NOT NULL`),
    uniqueIndex('payments_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
    uniqueIndex('payments_gateway_order_unique_idx')
      .on(table.gatewayOrderId)
      .where(sql`${table.gatewayOrderId} IS NOT NULL AND ${table.source} <> 'REVERSAL'`),
    uniqueIndex('payments_active_org_screenshot_sha256_unique_idx')
      .on(table.organizationId, table.screenshotSha256)
      .where(
        sql`${table.screenshotSha256} IS NOT NULL AND ${table.source} <> 'REVERSAL' AND ${table.approvalStatus} IN ('PENDING_APPROVAL', 'APPROVED')`
      ),
  ]
);

export const paymentReversals = pgTable(
  'payment_reversals',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    originalPaymentId: integer('original_payment_id')
      .references(() => payments.id)
      .notNull(),
    reversalPaymentId: integer('reversal_payment_id')
      .references(() => payments.id)
      .notNull(),
    reason: text('reason').notNull(),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id)
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check('payment_reversals_distinct_payments_check', sql`${table.originalPaymentId} <> ${table.reversalPaymentId}`),
    uniqueIndex('payment_reversals_original_payment_idx').on(table.originalPaymentId),
    uniqueIndex('payment_reversals_reversal_payment_idx').on(table.reversalPaymentId),
    index('payment_reversals_org_idx').on(table.organizationId),
  ]
);

export const notificationOutbox = pgTable(
  'notification_outbox',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id').references(() => properties.id),
    tenantId: integer('tenant_id').references(() => tenants.id),
    userId: integer('user_id').references(() => users.id),
    invoiceId: integer('invoice_id').references(() => invoices.id),
    channel: text('channel').notNull(),
    notificationType: text('notification_type').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    payload: jsonb('payload').$type<{ invoiceId: number; reminderKind: 'BEFORE_DUE' | 'OVERDUE' }>(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>(),
    status: text('status').notNull().default('PENDING'),
    attemptCount: integer('attempt_count').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at').defaultNow().notNull(),
    providerMessageId: text('provider_message_id'),
    providerStatusAt: timestamp('provider_status_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at'),
    readAt: timestamp('read_at'),
    lastError: text('last_error'),
    providerErrorCode: text('provider_error_code'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('notification_outbox_channel_check', sql`${table.channel} IN ('EMAIL', 'WHATSAPP', 'IN_APP')`),
    check(
      'notification_outbox_type_check',
      sql`${table.notificationType} IN ('RENT_REMINDER', 'INVOICE_ISSUED', 'PAYMENT_RECEIPT', 'COMPLAINT_UPDATE', 'NOTICE_BROADCAST', 'OWNER_INVITATION', 'TENANT_INVITATION', 'TENANT_ADMISSION', 'AUTH_OTP', 'PASSWORD_RESET', 'SUBSCRIPTION_ALERT')`
    ),
    check(
      'notification_outbox_status_check',
      sql`${table.status} IN ('QUEUED', 'PENDING', 'PROCESSING', 'UNKNOWN', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SKIPPED')`
    ),
    check('notification_outbox_attempt_count_check', sql`${table.attemptCount} >= 0`),
    uniqueIndex('notification_outbox_idempotency_idx').on(table.organizationId, table.idempotencyKey),
    index('notification_outbox_due_idx').on(table.status, table.nextAttemptAt),
    index('notification_outbox_tenant_idx').on(table.tenantId, table.createdAt),
    index('notification_outbox_user_idx').on(table.userId, table.createdAt),
    index('notification_outbox_provider_msg_idx').on(table.providerMessageId),
    uniqueIndex('notification_outbox_channel_provider_msg_unique_idx')
      .on(table.channel, table.providerMessageId)
      .where(sql`${table.providerMessageId} IS NOT NULL`),
  ]
);

export const inAppNotifications = pgTable(
  'in_app_notifications',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    tenantId: integer('tenant_id').references(() => tenants.id),
    outboxId: integer('outbox_id').references(() => notificationOutbox.id),
    type: text('type').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    status: text('status').notNull().default('UNREAD'),
    linkUrl: text('link_url'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    readAt: timestamp('read_at'),
  },
  (table) => [
    check('in_app_notifications_status_check', sql`${table.status} IN ('UNREAD', 'READ')`),
    index('in_app_notifications_org_idx').on(table.organizationId),
    index('in_app_notifications_user_status_idx').on(table.userId, table.status, table.createdAt),
    index('in_app_notifications_tenant_idx').on(table.tenantId),
    uniqueIndex('in_app_notifications_outbox_user_unique_idx')
      .on(table.outboxId, table.userId)
      .where(sql`${table.outboxId} IS NOT NULL`),
  ]
);

export const expenses = pgTable(
  'expenses',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id')
      .references(() => properties.id)
      .notNull(),
    category: expenseCategoryEnum('category').notNull(),
    amount: integer('amount').notNull(),
    expenseDate: text('expense_date').notNull(), // YYYY-MM-DD
    vendor: text('vendor').notNull().default(''),
    note: text('note').notNull().default(''),
    reference: text('reference').notNull().default(''),
    recordedByUserId: integer('recorded_by_user_id').references(() => users.id),
    idempotencyKey: text('idempotency_key'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('expenses_id_org_idx').on(table.id, table.organizationId),
    uniqueIndex('expenses_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
    index('expenses_org_ref_idx').on(table.organizationId, sql`lower(trim(${table.reference}))`),
    index('expenses_org_idx').on(table.organizationId),
    index('expenses_property_idx').on(table.propertyId),
    index('expenses_date_idx').on(table.expenseDate),
  ]
);

export const expenseAdjustments = pgTable(
  'expense_adjustments',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    expenseId: integer('expense_id').notNull(),
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    adjustmentType: text('adjustment_type').notNull(),
    amountDelta: integer('amount_delta').notNull(),
    targetAmount: integer('target_amount'),
    reason: text('reason').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'expense_adjustments_expense_org_fk',
      columns: [table.expenseId, table.organizationId],
      foreignColumns: [expenses.id, expenses.organizationId],
    }),
    check(
      'expense_adjustments_shape_check',
      sql`(${table.adjustmentType} = 'CORRECTION' AND ${table.targetAmount} IS NOT NULL AND ${table.targetAmount} > 0 AND ${table.amountDelta} <> 0) OR (${table.adjustmentType} = 'REVERSAL' AND ${table.targetAmount} IS NULL AND ${table.amountDelta} < 0)`
    ),
    uniqueIndex('expense_adjustments_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
    uniqueIndex('expense_adjustments_expense_reversal_idx')
      .on(table.expenseId)
      .where(sql`${table.adjustmentType} = 'REVERSAL'`),
    index('expense_adjustments_org_expense_idx').on(table.organizationId, table.expenseId),
  ]
);

export const complaints = pgTable(
  'complaints',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id')
      .references(() => properties.id)
      .notNull(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    title: text('title').notNull(),
    category: complaintCategoryEnum('category').notNull().default('OTHER'),
    description: text('description').notNull(),
    photoUrl: text('photo_url'),
    priority: complaintPriorityEnum('priority').notNull().default('MEDIUM'),
    status: complaintStatusEnum('status').notNull().default('OPEN'),
    assignedToUserId: integer('assigned_to_user_id').references(() => users.id),
    idempotencyKey: text('idempotency_key'),
    resolvedAt: timestamp('resolved_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('complaints_org_idx').on(table.organizationId),
    index('complaints_property_idx').on(table.propertyId),
    index('complaints_tenant_idx').on(table.tenantId),
    index('complaints_status_idx').on(table.status),
    uniqueIndex('complaints_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
  ]
);

export const complaintComments = pgTable(
  'complaint_comments',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    complaintId: integer('complaint_id')
      .references(() => complaints.id)
      .notNull(),
    authorUserId: integer('author_user_id').references(() => users.id),
    authorName: text('author_name').notNull(),
    authorRole: text('author_role').notNull(),
    body: text('body').notNull(),
    idempotencyKey: text('idempotency_key'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('complaint_comments_complaint_idx').on(table.complaintId),
    index('complaint_comments_org_idx').on(table.organizationId),
    uniqueIndex('complaint_comments_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
  ]
);

export const notices = pgTable(
  'notices',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id').references(() => properties.id),
    title: text('title').notNull(),
    body: text('body').notNull(),
    pinned: boolean('pinned').notNull().default(false),
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    createdByName: text('created_by_name').notNull().default('Management'),
    idempotencyKey: text('idempotency_key'),
    archivedAt: timestamp('archived_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('notices_org_idx').on(table.organizationId),
    index('notices_property_idx').on(table.propertyId),
    uniqueIndex('notices_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
  ]
);

export const enquiries = pgTable(
  'enquiries',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id')
      .references(() => properties.id)
      .notNull(),
    name: text('name').notNull(),
    phone: text('phone'),
    email: text('email'),
    preferredRoomType: text('preferred_room_type').notNull().default('DOUBLE'),
    moveInDate: text('move_in_date'),
    message: text('message').notNull().default(''),
    status: enquiryStatusEnum('status').notNull().default('NEW_ENQUIRY'),
    source: text('source').notNull().default('PUBLIC_LISTING'),
    notes: text('notes').notNull().default(''),
    idempotencyKey: text('idempotency_key'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('enquiries_org_idx').on(table.organizationId),
    index('enquiries_property_idx').on(table.propertyId),
    index('enquiries_status_idx').on(table.status),
    uniqueIndex('enquiries_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
  ]
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id').references(() => properties.id),
    actorUserId: integer('actor_user_id').references(() => users.id),
    actorName: text('actor_name').notNull(),
    actorRole: text('actor_role').notNull(),
    action: text('action').notNull(),
    module: text('module').notNull().default('SYSTEM'),
    eventCategory: text('event_category').notNull().default('OPERATION'),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    description: text('description'),
    previousValue: jsonb('previous_value').$type<Record<string, unknown> | null>(),
    newValue: jsonb('new_value').$type<Record<string, unknown> | null>(),
    correlationId: text('correlation_id'),
    idempotencyKey: text('idempotency_key'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('audit_logs_org_idx').on(table.organizationId),
    index('audit_logs_created_idx').on(table.createdAt),
    index('audit_logs_org_property_created_idx').on(table.organizationId, table.propertyId, table.createdAt),
    index('audit_logs_org_module_created_idx').on(table.organizationId, table.module, table.createdAt),
    index('audit_logs_org_category_created_idx').on(table.organizationId, table.eventCategory, table.createdAt),
    index('audit_logs_org_actor_created_idx').on(table.organizationId, table.actorUserId, table.createdAt),
    uniqueIndex('audit_logs_org_idempotency_idx')
      .on(table.organizationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
  ]
);

export const pricingVersions = pgTable(
  'pricing_versions',
  {
    versionId: text('version_id').primaryKey(),
    offer: text('offer').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    firstPropertyMonthlyPaise: bigint('first_property_monthly_paise', { mode: 'bigint' }).notNull(),
    additionalPropertyMonthlyPaise: bigint('additional_property_monthly_paise', { mode: 'bigint' }).notNull(),
    perBedMonthlyPaise: bigint('per_bed_monthly_paise', { mode: 'bigint' }).notNull(),
    minimumMonthlyPaise: bigint('minimum_monthly_paise', { mode: 'bigint' }).notNull(),
    annualDiscountBasisPoints: integer('annual_discount_basis_points').notNull(),
    trialDurationDays: integer('trial_duration_days').notNull(),
    priceLockMonths: integer('price_lock_months'),
    whatsappUtilityPerMessagePaise: bigint('whatsapp_utility_per_message_paise', { mode: 'bigint' }).notNull(),
    whatsappMarketingPerMessagePaise: bigint('whatsapp_marketing_per_message_paise', { mode: 'bigint' }).notNull(),
    emailFreePerBedPerMonth: integer('email_free_per_bed_per_month').notNull(),
    inAppPerMessagePaise: bigint('in_app_per_message_paise', { mode: 'bigint' }).notNull(),
    status: text('status').notNull().default('DRAFT'),
    revision: integer('revision').notNull().default(1),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    publishedByUserId: integer('published_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    publishedAt: timestamp('published_at'),
  },
  (table) => [
    check('pricing_versions_version_id_nonempty_check', sql`length(trim(${table.versionId})) > 0`),
    check('pricing_versions_offer_check', sql`${table.offer} IN ('LAUNCH', 'STANDARD')`),
    check('pricing_versions_status_check', sql`${table.status} IN ('DRAFT', 'PUBLISHED', 'RETIRED')`),
    check('pricing_versions_revision_check', sql`${table.revision} >= 1`),
    check(
      'pricing_versions_money_nonnegative_check',
      sql`${table.firstPropertyMonthlyPaise} >= 0
        AND ${table.additionalPropertyMonthlyPaise} >= 0
        AND ${table.perBedMonthlyPaise} >= 0
        AND ${table.minimumMonthlyPaise} >= 0
        AND ${table.whatsappUtilityPerMessagePaise} >= 0
        AND ${table.whatsappMarketingPerMessagePaise} >= 0
        AND ${table.inAppPerMessagePaise} = 0`
    ),
    check(
      'pricing_versions_annual_discount_check',
      sql`${table.annualDiscountBasisPoints} BETWEEN 0 AND 10000`
    ),
    check('pricing_versions_trial_duration_check', sql`${table.trialDurationDays} > 0`),
    check(
      'pricing_versions_price_lock_check',
      sql`${table.priceLockMonths} IS NULL OR ${table.priceLockMonths} >= 0`
    ),
    check(
      'pricing_versions_email_allowance_check',
      sql`${table.emailFreePerBedPerMonth} >= 0`
    ),
    check(
      'pricing_versions_publication_metadata_check',
      sql`(${table.status} = 'DRAFT' AND ${table.publishedByUserId} IS NULL AND ${table.publishedAt} IS NULL)
        OR (${table.status} IN ('PUBLISHED', 'RETIRED') AND ${table.publishedByUserId} IS NOT NULL AND ${table.publishedAt} IS NOT NULL)`
    ),
    uniqueIndex('pricing_versions_offer_effective_unique_idx').on(table.offer, table.effectiveFrom),
    index('pricing_versions_status_effective_idx').on(table.status, table.effectiveFrom),
    index('pricing_versions_created_by_idx').on(table.createdByUserId),
  ]
);

export const pricingPublicationChallenges = pgTable(
  'pricing_publication_challenges',
  {
    challengeId: text('challenge_id').primaryKey(),
    actorUserId: integer('actor_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    sessionId: text('session_id').notNull(),
    action: text('action').notNull(),
    versionId: text('version_id')
      .references(() => pricingVersions.versionId, { onDelete: 'cascade' })
      .notNull(),
    expectedRevision: integer('expected_revision').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    otpHash: text('otp_hash').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    lockedUntil: timestamp('locked_until'),
    consumedAt: timestamp('consumed_at'),
    invalidatedAt: timestamp('invalidated_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check('pricing_pub_challenges_action_check', sql`${table.action} IN ('PUBLISH', 'RETIRE')`),
    check('pricing_pub_challenges_expected_revision_check', sql`${table.expectedRevision} >= 1`),
    check('pricing_pub_challenges_attempt_count_check', sql`${table.attemptCount} >= 0`),
    check('pricing_pub_challenges_max_attempts_check', sql`${table.maxAttempts} > 0`),
    index('pricing_pub_challenges_actor_action_version_idx').on(
      table.actorUserId,
      table.action,
      table.versionId,
      table.createdAt
    ),
    uniqueIndex('pricing_pub_challenges_active_unique_idx')
      .on(table.actorUserId, table.action, table.versionId)
      .where(sql`${table.consumedAt} IS NULL AND ${table.invalidatedAt} IS NULL`),
  ]
);

export const organizationEncryptionKeys = pgTable(
  'organization_encryption_keys',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    keyVersion: integer('key_version').notNull(),
    wrappedKey: jsonb('wrapped_key').$type<WrappedDataKey>().notNull(),
    wrappingKeyVersion: text('wrapping_key_version').notNull(),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    rotatedAt: timestamp('rotated_at'),
  },
  (table) => [
    check('org_encryption_keys_key_version_check', sql`${table.keyVersion} >= 1`),
    check('org_encryption_keys_status_check', sql`${table.status} IN ('ACTIVE', 'RETIRED')`),
    uniqueIndex('org_encryption_keys_org_version_idx').on(table.organizationId, table.keyVersion),
    uniqueIndex('org_encryption_keys_org_active_idx')
      .on(table.organizationId)
      .where(sql`${table.status} = 'ACTIVE'`),
    index('org_encryption_keys_wrapping_status_idx').on(table.wrappingKeyVersion, table.status),
  ]
);

export const uploadedFiles = pgTable(
  'uploaded_files',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    ownerUserId: integer('owner_user_id').references(() => users.id),
    tenantId: integer('tenant_id').references(() => tenants.id),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    storageKey: text('storage_key').notNull(),
    provider: text('provider').notNull().default('local_db'),
    storageLocation: text('storage_location'),
    externalUrl: text('external_url'),
    contentBase64: text('content_base64'),
    contentSha256: text('content_sha256'),
    isPrivate: boolean('is_private').notNull().default(true),
    status: text('status').notNull().default('READY'),
    category: text('category').notNull().default('OTHER'),
    encryptionVersion: integer('encryption_version').notNull().default(0),
    encryptionKeyVersion: integer('encryption_key_version'),
    expiresAt: timestamp('expires_at'),
    deleteAttempts: integer('delete_attempts').notNull().default(0),
    nextDeleteAttemptAt: timestamp('next_delete_attempt_at'),
    lastDeleteError: text('last_delete_error'),
    deleteClaimToken: text('delete_claim_token'),
    deleteRequestedAt: timestamp('delete_requested_at'),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check(
      'uploaded_files_status_check',
      sql`${table.status} IN ('PENDING_UPLOAD', 'READY', 'DELETE_PENDING', 'DELETED')`
    ),
    check('uploaded_files_delete_attempts_check', sql`${table.deleteAttempts} >= 0`),
    check(
      'uploaded_files_category_check',
      sql`${table.category} IN ('KYC_DOCUMENT', 'PAYMENT_PROOF', 'PAYMENT_SIGNATURE', 'PAYMENT_QR', 'COMPLAINT_PHOTO', 'PROPERTY_IMAGE', 'PROPERTY_VIDEO', 'PROFILE_AVATAR', 'OTHER')`
    ),
    check('uploaded_files_encryption_version_check', sql`${table.encryptionVersion} IN (0, 1)`),
    check(
      'uploaded_files_encryption_key_version_check',
      sql`(${table.encryptionVersion} = 0 AND ${table.encryptionKeyVersion} IS NULL) OR (${table.encryptionVersion} >= 1 AND ${table.encryptionKeyVersion} >= 1)`
    ),
    index('uploaded_files_org_idx').on(table.organizationId),
    index('uploaded_files_org_sha256_idx')
      .on(table.organizationId, table.contentSha256)
      .where(sql`${table.contentSha256} IS NOT NULL`),
    index('uploaded_files_tenant_idx').on(table.tenantId),
    index('uploaded_files_status_expires_idx').on(table.status, table.expiresAt),
    index('uploaded_files_delete_pending_idx')
      .on(table.status, table.nextDeleteAttemptAt)
      .where(sql`${table.status} = 'DELETE_PENDING'`),
    index('uploaded_files_encryption_migration_idx').on(
      table.encryptionVersion,
      table.isPrivate,
      table.status
    ),
  ]
);

export const moveOutRequests = pgTable(
  'move_out_requests',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id')
      .references(() => properties.id)
      .notNull(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    requestedLeaveDate: text('requested_leave_date').notNull(),
    reason: text('reason').notNull().default(''),
    notes: text('notes').notNull().default(''),
    status: text('status').notNull().default('SUBMITTED'), // SUBMITTED | UNDER_REVIEW | APPROVED | REJECTED
    ownerNote: text('owner_note').notNull().default(''),
    reviewedByUserId: integer('reviewed_by_user_id').references(() => users.id),
    reviewedAt: timestamp('reviewed_at'),
    idempotencyKey: text('idempotency_key'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('move_out_requests_org_idx').on(table.organizationId),
    index('move_out_requests_tenant_idx').on(table.tenantId),
    index('move_out_requests_status_idx').on(table.status),
    uniqueIndex('move_out_requests_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
    uniqueIndex('move_out_requests_active_tenant_unique_idx')
      .on(table.tenantId)
      .where(sql`${table.status} IN ('SUBMITTED', 'UNDER_REVIEW')`),
  ]
);

export const dailyLogbookEntries = pgTable(
  'daily_logbook_entries',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id)
      .notNull(),
    propertyId: integer('property_id')
      .references(() => properties.id)
      .notNull(),
    entryDate: text('entry_date').notNull(), // YYYY-MM-DD
    shift: text('shift').notNull().default('GENERAL'),
    category: text('category').notNull().default('NOTE'),
    summary: text('summary').notNull(),
    details: text('details'),
    tenantId: integer('tenant_id').references(() => tenants.id),
    recordedByUserId: integer('recorded_by_user_id')
      .references(() => users.id)
      .notNull(),
    entryStatus: text('entry_status').notNull().default('ACTIVE'),
    correctsEntryId: integer('corrects_entry_id'),
    voidedAt: timestamp('voided_at'),
    voidedByUserId: integer('voided_by_user_id').references(() => users.id),
    voidReason: text('void_reason'),
    idempotencyKey: text('idempotency_key'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check(
      'daily_logbook_entries_shift_check',
      sql`${table.shift} IN ('MORNING', 'EVENING', 'NIGHT', 'GENERAL')`
    ),
    check(
      'daily_logbook_entries_category_check',
      sql`${table.category} IN ('CHECK_IN', 'CHECK_OUT', 'VISITOR', 'MAINTENANCE', 'HANDOVER', 'INCIDENT', 'NOTE')`
    ),
    check(
      'daily_logbook_entries_status_check',
      sql`${table.entryStatus} IN ('ACTIVE', 'VOIDED')`
    ),
    index('daily_logbook_entries_org_idx').on(table.organizationId),
    index('daily_logbook_entries_property_date_idx').on(table.propertyId, table.entryDate),
    index('daily_logbook_entries_tenant_idx').on(table.tenantId),
    uniqueIndex('daily_logbook_entries_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
  ]
);

// Relations
export const organizationsRelations = relations(organizations, ({ many }) => ({
  users: many(users),
  properties: many(properties),
  tenants: many(tenants),
  invoices: many(invoices),
}));

export const pricingVersionsRelations = relations(pricingVersions, ({ one }) => ({
  createdBy: one(users, {
    fields: [pricingVersions.createdByUserId],
    references: [users.id],
    relationName: 'pricingVersionCreatedBy',
  }),
  publishedBy: one(users, {
    fields: [pricingVersions.publishedByUserId],
    references: [users.id],
    relationName: 'pricingVersionPublishedBy',
  }),
}));

export const propertiesRelations = relations(properties, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [properties.organizationId],
    references: [organizations.id],
  }),
  floors: many(floors),
  rooms: many(rooms),
  beds: many(beds),
  tenants: many(tenants),
  enquiries: many(enquiries),
}));

export const floorsRelations = relations(floors, ({ one, many }) => ({
  property: one(properties, {
    fields: [floors.propertyId],
    references: [properties.id],
  }),
  rooms: many(rooms),
}));

export const roomsRelations = relations(rooms, ({ one, many }) => ({
  floor: one(floors, {
    fields: [rooms.floorId],
    references: [floors.id],
  }),
  property: one(properties, {
    fields: [rooms.propertyId],
    references: [properties.id],
  }),
  beds: many(beds),
}));

export const bedsRelations = relations(beds, ({ one }) => ({
  room: one(rooms, {
    fields: [beds.roomId],
    references: [rooms.id],
  }),
  property: one(properties, {
    fields: [beds.propertyId],
    references: [properties.id],
  }),
}));

export const tenantsRelations = relations(tenants, ({ one, many }) => ({
  property: one(properties, {
    fields: [tenants.propertyId],
    references: [properties.id],
  }),
  bed: one(beds, {
    fields: [tenants.bedId],
    references: [beds.id],
  }),
  invoices: many(invoices),
  complaints: many(complaints),
}));

export const invoicesRelations = relations(invoices, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [invoices.tenantId],
    references: [tenants.id],
  }),
  property: one(properties, {
    fields: [invoices.propertyId],
    references: [properties.id],
  }),
  payments: many(payments),
}));

export const paymentsRelations = relations(payments, ({ one }) => ({
  invoice: one(invoices, {
    fields: [payments.invoiceId],
    references: [invoices.id],
  }),
  tenant: one(tenants, {
    fields: [payments.tenantId],
    references: [tenants.id],
  }),
  gatewayOrder: one(paymentGatewayOrders, {
    fields: [payments.gatewayOrderId],
    references: [paymentGatewayOrders.id],
  }),
}));

export const paymentGatewayOrdersRelations = relations(paymentGatewayOrders, ({ one }) => ({
  organization: one(organizations, {
    fields: [paymentGatewayOrders.organizationId],
    references: [organizations.id],
  }),
  invoice: one(invoices, {
    fields: [paymentGatewayOrders.invoiceId],
    references: [invoices.id],
  }),
  tenant: one(tenants, {
    fields: [paymentGatewayOrders.tenantId],
    references: [tenants.id],
  }),
}));

export const inAppNotificationsRelations = relations(inAppNotifications, ({ one }) => ({
  organization: one(organizations, {
    fields: [inAppNotifications.organizationId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [inAppNotifications.userId],
    references: [users.id],
  }),
  tenant: one(tenants, {
    fields: [inAppNotifications.tenantId],
    references: [tenants.id],
  }),
  outbox: one(notificationOutbox, {
    fields: [inAppNotifications.outboxId],
    references: [notificationOutbox.id],
  }),
}));

export const dailyLogbookEntriesRelations = relations(dailyLogbookEntries, ({ one }) => ({
  organization: one(organizations, {
    fields: [dailyLogbookEntries.organizationId],
    references: [organizations.id],
  }),
  property: one(properties, {
    fields: [dailyLogbookEntries.propertyId],
    references: [properties.id],
  }),
  tenant: one(tenants, {
    fields: [dailyLogbookEntries.tenantId],
    references: [tenants.id],
  }),
  recordedBy: one(users, {
    fields: [dailyLogbookEntries.recordedByUserId],
    references: [users.id],
  }),
}));

export const complaintsRelations = relations(complaints, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [complaints.tenantId],
    references: [tenants.id],
  }),
  property: one(properties, {
    fields: [complaints.propertyId],
    references: [properties.id],
  }),
  comments: many(complaintComments),
}));

export const complaintCommentsRelations = relations(complaintComments, ({ one }) => ({
  complaint: one(complaints, {
    fields: [complaintComments.complaintId],
    references: [complaints.id],
  }),
}));

// =============================================================================
// Commercial Platform Tables (M1 — Migration 0022+)
// =============================================================================

export const platformSettingsVersions = pgTable(
  'platform_settings_versions',
  {
    id: serial('id').primaryKey(),
    versionNumber: integer('version_number').notNull(),
    trialDurationDays: integer('trial_duration_days').notNull().default(30),
    gracePeriodDays: integer('grace_period_days').notNull().default(7),
    defaultBillingPeriod: text('default_billing_period').notNull().default('UNCONFIRMED'),
    commercialRuleConfirmed: boolean('commercial_rule_confirmed').notNull().default(false),
    introEligibilityUnit: text('intro_eligibility_unit').notNull().default('NONE'),
    introEligibilityThreshold: integer('intro_eligibility_threshold'),
    paymentRetryMaxAttempts: integer('payment_retry_max_attempts').notNull().default(3),
    paymentRetryBackoffHours: integer('payment_retry_backoff_hours').notNull().default(24),
    expiryBehavior: text('expiry_behavior').notNull().default('READ_ONLY_GRACE'),
    suspensionPolicy: text('suspension_policy').notNull().default('MANUAL_AND_AUTO_PAST_DUE'),
    walletLowBalanceThresholdPaise: bigint('wallet_low_balance_threshold_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`10000`),
    walletInsufficientBalancePolicy: text('wallet_insufficient_balance_policy')
      .notNull()
      .default('PAUSE_WHATSAPP_CONTINUE_EMAIL_INAPP'),
    planEntitlementsJson: jsonb('plan_entitlements_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    notificationFundingPolicyJson: jsonb('notification_funding_policy_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    commercialDescriptionsJson: jsonb('commercial_descriptions_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    listingMonthlyPricePaise: integer('listing_monthly_price_paise').notNull().default(0),
    showListingPricePublicly: boolean('show_listing_price_publicly').notNull().default(false),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    reason: text('reason').notNull().default(''),
    effectiveFrom: timestamp('effective_from').defaultNow().notNull(),
    isActive: boolean('is_active').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check('platform_settings_version_number_check', sql`${table.versionNumber} >= 1`),
    check('platform_settings_trial_days_check', sql`${table.trialDurationDays} > 0`),
    check('platform_settings_grace_days_check', sql`${table.gracePeriodDays} >= 0`),
    check(
      'platform_settings_billing_period_check',
      sql`${table.defaultBillingPeriod} IN ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM', 'UNCONFIRMED')`
    ),
    check(
      'platform_settings_intro_unit_check',
      sql`${table.introEligibilityUnit} IN ('NONE', 'ORGANIZATIONS', 'BEDS', 'TENANTS')`
    ),
    check(
      'platform_settings_intro_threshold_check',
      sql`${table.introEligibilityThreshold} IS NULL OR ${table.introEligibilityThreshold} >= 0`
    ),
    check('platform_settings_retry_attempts_check', sql`${table.paymentRetryMaxAttempts} >= 0`),
    check('platform_settings_retry_backoff_check', sql`${table.paymentRetryBackoffHours} >= 0`),
    check(
      'platform_settings_expiry_behavior_check',
      sql`${table.expiryBehavior} IN ('READ_ONLY_GRACE', 'SUSPEND_WRITES', 'LOCK_PORTAL')`
    ),
    check(
      'platform_settings_wallet_threshold_check',
      sql`${table.walletLowBalanceThresholdPaise} >= 0`
    ),
    check(
      'platform_settings_wallet_policy_check',
      sql`${table.walletInsufficientBalancePolicy} IN ('PAUSE_WHATSAPP_CONTINUE_EMAIL_INAPP', 'BLOCK_OWNER_FUNDED', 'ALLOW_POSTPAID_GRACE')`
    ),
    check(
      'platform_settings_listing_price_check',
      sql`${table.listingMonthlyPricePaise} >= 0`
    ),
    uniqueIndex('platform_settings_versions_number_idx').on(table.versionNumber),
    uniqueIndex('platform_settings_versions_active_idx')
      .on(table.isActive)
      .where(sql`${table.isActive} IS TRUE`),
    index('platform_settings_versions_effective_idx').on(table.effectiveFrom),
  ]
);

export const pricingRules = pgTable(
  'pricing_rules',
  {
    ruleId: text('rule_id').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    scope: text('scope').notNull().default('GLOBAL_DEFAULT'),
    pricingModel: text('pricing_model').notNull().default('PER_BED_PLUS_PLATFORM'),
    offer: text('offer'),
    planTier: text('plan_tier'),
    billingPeriod: text('billing_period').notNull().default('MONTHLY'),
    customBillingMonths: integer('custom_billing_months'),
    perBedChargePaise: bigint('per_bed_charge_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    fixedPlatformChargePaise: bigint('fixed_platform_charge_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    additionalPropertyChargePaise: bigint('additional_property_charge_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    minimumMonthlyPaise: bigint('minimum_monthly_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    annualDiscountBasisPoints: integer('annual_discount_basis_points').notNull().default(0),
    gstRateBasisPoints: integer('gst_rate_basis_points').notNull().default(0),
    gstEnabled: boolean('gst_enabled').notNull().default(false),
    minBedCount: integer('min_bed_count'),
    maxBedCount: integer('max_bed_count'),
    minTenantCount: integer('min_tenant_count'),
    maxTenantCount: integer('max_tenant_count'),
    introEligibilityUnit: text('intro_eligibility_unit').notNull().default('NONE'),
    introEligibilityThreshold: integer('intro_eligibility_threshold'),
    firstYearEligible: boolean('first_year_eligible').notNull().default(true),
    renewalEligible: boolean('renewal_eligible').notNull().default(true),
    introductoryEligible: boolean('introductory_eligible').notNull().default(false),
    commercialRuleConfirmed: boolean('commercial_rule_confirmed').notNull().default(false),
    priority: integer('priority').notNull().default(100),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    status: text('status').notNull().default('DRAFT'),
    revision: integer('revision').notNull().default(1),
    replacesRuleId: text('replaces_rule_id'),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
    publishedByUserId: integer('published_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    publishedAt: timestamp('published_at'),
    retiredByUserId: integer('retired_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    retiredAt: timestamp('retired_at'),
  },
  (table) => [
    check('pricing_rules_id_nonempty_check', sql`length(trim(${table.ruleId})) > 0`),
    check('pricing_rules_name_nonempty_check', sql`length(trim(${table.name})) > 0`),
    check(
      'pricing_rules_scope_check',
      sql`${table.scope} IN ('GLOBAL_DEFAULT', 'PLAN_SPECIFIC', 'NEW_ORG', 'EXISTING_ORG', 'GLOBAL_PROMOTIONAL', 'ORG_PROMOTIONAL', 'ORG_OVERRIDE', 'CUSTOM_NEGOTIATED')`
    ),
    check(
      'pricing_rules_model_check',
      sql`${table.pricingModel} IN ('PER_BED_PLUS_PLATFORM', 'FLAT_RATE', 'TIERED', 'CUSTOM')`
    ),
    check(
      'pricing_rules_offer_check',
      sql`${table.offer} IS NULL OR ${table.offer} IN ('LAUNCH', 'STANDARD')`
    ),
    check(
      'pricing_rules_plan_tier_check',
      sql`${table.planTier} IS NULL OR ${table.planTier} IN ('FREE', 'STARTER', 'GROWTH', 'ENTERPRISE')`
    ),
    check(
      'pricing_rules_billing_period_check',
      sql`${table.billingPeriod} IN ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM')`
    ),
    check(
      'pricing_rules_custom_months_check',
      sql`(${table.billingPeriod} <> 'CUSTOM' AND ${table.customBillingMonths} IS NULL) OR (${table.billingPeriod} = 'CUSTOM' AND ${table.customBillingMonths} IS NOT NULL AND ${table.customBillingMonths} > 0)`
    ),
    check(
      'pricing_rules_money_nonnegative_check',
      sql`${table.perBedChargePaise} >= 0
        AND ${table.fixedPlatformChargePaise} >= 0
        AND ${table.additionalPropertyChargePaise} >= 0
        AND ${table.minimumMonthlyPaise} >= 0`
    ),
    check(
      'pricing_rules_discount_bps_check',
      sql`${table.annualDiscountBasisPoints} BETWEEN 0 AND 10000 AND ${table.gstRateBasisPoints} BETWEEN 0 AND 10000`
    ),
    check(
      'pricing_rules_bed_bounds_check',
      sql`(${table.minBedCount} IS NULL OR ${table.minBedCount} >= 0)
        AND (${table.maxBedCount} IS NULL OR ${table.maxBedCount} >= 0)
        AND (${table.minBedCount} IS NULL OR ${table.maxBedCount} IS NULL OR ${table.maxBedCount} >= ${table.minBedCount})`
    ),
    check(
      'pricing_rules_tenant_bounds_check',
      sql`(${table.minTenantCount} IS NULL OR ${table.minTenantCount} >= 0)
        AND (${table.maxTenantCount} IS NULL OR ${table.maxTenantCount} >= 0)
        AND (${table.minTenantCount} IS NULL OR ${table.maxTenantCount} IS NULL OR ${table.maxTenantCount} >= ${table.minTenantCount})`
    ),
    check(
      'pricing_rules_intro_unit_check',
      sql`${table.introEligibilityUnit} IN ('NONE', 'ORGANIZATIONS', 'BEDS', 'TENANTS')`
    ),
    check(
      'pricing_rules_intro_threshold_check',
      sql`${table.introEligibilityThreshold} IS NULL OR ${table.introEligibilityThreshold} >= 0`
    ),
    check(
      'pricing_rules_effective_window_check',
      sql`${table.effectiveTo} IS NULL OR ${table.effectiveTo} >= ${table.effectiveFrom}`
    ),
    check('pricing_rules_status_check', sql`${table.status} IN ('DRAFT', 'PUBLISHED', 'RETIRED')`),
    check('pricing_rules_revision_check', sql`${table.revision} >= 1`),
    index('pricing_rules_status_scope_effective_idx').on(
      table.status,
      table.scope,
      table.effectiveFrom
    ),
    index('pricing_rules_priority_idx').on(table.priority, table.effectiveFrom),
    index('pricing_rules_plan_tier_idx').on(table.planTier),
  ]
);

export const organizationPricingAssignments = pgTable(
  'organization_pricing_assignments',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    ruleId: text('rule_id')
      .references(() => pricingRules.ruleId, { onDelete: 'restrict' })
      .notNull(),
    assignmentType: text('assignment_type').notNull().default('ORG_OVERRIDE'),
    customPerBedPaise: bigint('custom_per_bed_paise', { mode: 'bigint' }),
    customFixedPlatformPaise: bigint('custom_fixed_platform_paise', { mode: 'bigint' }),
    customMinimumMonthlyPaise: bigint('custom_minimum_monthly_paise', { mode: 'bigint' }),
    effectiveFrom: timestamp('effective_from').defaultNow().notNull(),
    effectiveTo: timestamp('effective_to'),
    priceLockUntil: timestamp('price_lock_until'),
    isActive: boolean('is_active').notNull().default(true),
    reason: text('reason').notNull().default(''),
    assignedByUserId: integer('assigned_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    revokedByUserId: integer('revoked_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check(
      'org_pricing_assignments_type_check',
      sql`${table.assignmentType} IN ('ORG_OVERRIDE', 'CUSTOM_NEGOTIATED', 'ORG_PROMOTIONAL')`
    ),
    check(
      'org_pricing_assignments_custom_money_check',
      sql`(${table.customPerBedPaise} IS NULL OR ${table.customPerBedPaise} >= 0)
        AND (${table.customFixedPlatformPaise} IS NULL OR ${table.customFixedPlatformPaise} >= 0)
        AND (${table.customMinimumMonthlyPaise} IS NULL OR ${table.customMinimumMonthlyPaise} >= 0)`
    ),
    check(
      'org_pricing_assignments_window_check',
      sql`${table.effectiveTo} IS NULL OR ${table.effectiveTo} > ${table.effectiveFrom}`
    ),
    index('org_pricing_assignments_org_idx').on(table.organizationId, table.isActive),
    index('org_pricing_assignments_rule_idx').on(table.ruleId),
    uniqueIndex('org_pricing_assignments_active_unique_idx')
      .on(table.organizationId, table.ruleId)
      .where(sql`${table.isActive} IS TRUE`),
  ]
);

export const coupons = pgTable(
  'coupons',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    discountType: text('discount_type').notNull(),
    discountValue: bigint('discount_value', { mode: 'bigint' }).notNull(),
    maxDiscountCapPaise: bigint('max_discount_cap_paise', { mode: 'bigint' }),
    minInvoiceSubtotalPaise: bigint('min_invoice_subtotal_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    startsAt: timestamp('starts_at').notNull(),
    expiresAt: timestamp('expires_at'),
    isActive: boolean('is_active').notNull().default(true),
    retiredAt: timestamp('retired_at'),
    retiredByUserId: integer('retired_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    maxTotalRedemptions: integer('max_total_redemptions'),
    maxRedemptionsPerOrg: integer('max_redemptions_per_org'),
    currentRedemptionsCount: integer('current_redemptions_count').notNull().default(0),
    eligiblePlans: jsonb('eligible_plans').$type<string[]>().notNull().default([]),
    allowedBillingPeriods: jsonb('allowed_billing_periods').$type<string[]>().notNull().default([]),
    newCustomerEligible: boolean('new_customer_eligible').notNull().default(true),
    existingCustomerEligible: boolean('existing_customer_eligible').notNull().default(true),
    firstSubscriptionEligible: boolean('first_subscription_eligible').notNull().default(true),
    renewalEligible: boolean('renewal_eligible').notNull().default(true),
    minBedCount: integer('min_bed_count'),
    maxBedCount: integer('max_bed_count'),
    minTenantCount: integer('min_tenant_count'),
    maxTenantCount: integer('max_tenant_count'),
    restrictToAssignedOrgs: boolean('restrict_to_assigned_orgs').notNull().default(false),
    stackable: boolean('stackable').notNull().default(false),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('coupons_code_nonempty_check', sql`length(trim(${table.code})) > 0`),
    check('coupons_discount_type_check', sql`${table.discountType} IN ('PERCENTAGE', 'FIXED_AMOUNT')`),
    check(
      'coupons_discount_value_check',
      sql`${table.discountValue} > 0 AND (${table.discountType} <> 'PERCENTAGE' OR ${table.discountValue} <= 10000)`
    ),
    check(
      'coupons_money_nonnegative_check',
      sql`(${table.maxDiscountCapPaise} IS NULL OR ${table.maxDiscountCapPaise} >= 0)
        AND ${table.minInvoiceSubtotalPaise} >= 0`
    ),
    check(
      'coupons_date_window_check',
      sql`${table.expiresAt} IS NULL OR ${table.expiresAt} > ${table.startsAt}`
    ),
    check(
      'coupons_redemption_limits_check',
      sql`(${table.maxTotalRedemptions} IS NULL OR ${table.maxTotalRedemptions} > 0)
        AND (${table.maxRedemptionsPerOrg} IS NULL OR ${table.maxRedemptionsPerOrg} > 0)
        AND ${table.currentRedemptionsCount} >= 0`
    ),
    check(
      'coupons_bed_bounds_check',
      sql`(${table.minBedCount} IS NULL OR ${table.minBedCount} >= 0)
        AND (${table.maxBedCount} IS NULL OR ${table.maxBedCount} >= 0)
        AND (${table.minBedCount} IS NULL OR ${table.maxBedCount} IS NULL OR ${table.maxBedCount} >= ${table.minBedCount})`
    ),
    check(
      'coupons_tenant_bounds_check',
      sql`(${table.minTenantCount} IS NULL OR ${table.minTenantCount} >= 0)
        AND (${table.maxTenantCount} IS NULL OR ${table.maxTenantCount} >= 0)
        AND (${table.minTenantCount} IS NULL OR ${table.maxTenantCount} IS NULL OR ${table.maxTenantCount} >= ${table.minTenantCount})`
    ),
    uniqueIndex('coupons_code_idx').on(table.code),
    uniqueIndex('coupons_lower_code_unique_idx').on(sql`lower(trim(${table.code}))`),
    index('coupons_active_dates_idx').on(table.isActive, table.startsAt, table.expiresAt),
  ]
);

export const organizationCouponAssignments = pgTable(
  'organization_coupon_assignments',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    couponId: integer('coupon_id')
      .references(() => coupons.id, { onDelete: 'cascade' })
      .notNull(),
    isActive: boolean('is_active').notNull().default(true),
    assignedByUserId: integer('assigned_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    removedByUserId: integer('removed_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    removedAt: timestamp('removed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('org_coupon_assignments_org_coupon_idx').on(table.organizationId, table.couponId),
    index('org_coupon_assignments_coupon_idx').on(table.couponId, table.isActive),
  ]
);

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    planTier: text('plan_tier').notNull().default('GROWTH'),
    status: text('status').notNull().default('PILOT'),
    billingPeriod: text('billing_period').notNull().default('MONTHLY'),
    pricingRuleId: text('pricing_rule_id').references(() => pricingRules.ruleId, {
      onDelete: 'restrict',
    }),
    pricingVersionId: text('pricing_version_id').references(() => pricingVersions.versionId, {
      onDelete: 'restrict',
    }),
    activationEvent: text('activation_event'),
    activatedAt: timestamp('activated_at'),
    trialStartedAt: timestamp('trial_started_at'),
    trialEndsAt: timestamp('trial_ends_at'),
    currentPeriodStart: timestamp('current_period_start'),
    currentPeriodEnd: timestamp('current_period_end'),
    renewalAt: timestamp('renewal_at'),
    graceEndsAt: timestamp('grace_ends_at'),
    priceLockUntil: timestamp('price_lock_until'),
    cancelledAt: timestamp('cancelled_at'),
    cancellationReason: text('cancellation_reason'),
    suspendedAt: timestamp('suspended_at'),
    suspensionReason: text('suspension_reason'),
    expiredAt: timestamp('expired_at'),
    autoRenew: boolean('auto_renew').notNull().default(true),
    isFirstSubscription: boolean('is_first_subscription').notNull().default(true),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check(
      'subscriptions_plan_tier_check',
      sql`${table.planTier} IN ('FREE', 'STARTER', 'GROWTH', 'ENTERPRISE')`
    ),
    check(
      'subscriptions_status_check',
      sql`${table.status} IN ('PILOT', 'TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED')`
    ),
    check(
      'subscriptions_billing_period_check',
      sql`${table.billingPeriod} IN ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM')`
    ),
    check(
      'subscriptions_trial_window_check',
      sql`${table.trialStartedAt} IS NULL OR ${table.trialEndsAt} IS NULL OR ${table.trialEndsAt} > ${table.trialStartedAt}`
    ),
    index('subscriptions_org_idx').on(table.organizationId, table.status),
    index('subscriptions_renewal_idx').on(table.renewalAt),
  ]
);

export const subscriptionEvents = pgTable(
  'subscription_events',
  {
    id: serial('id').primaryKey(),
    subscriptionId: integer('subscription_id')
      .references(() => subscriptions.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    eventType: text('event_type').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    reason: text('reason'),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('subscription_events_sub_created_idx').on(table.subscriptionId, table.createdAt),
    index('subscription_events_org_created_idx').on(table.organizationId, table.createdAt),
  ]
);

export const subscriptionInvoices = pgTable(
  'subscription_invoices',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    subscriptionId: integer('subscription_id')
      .references(() => subscriptions.id, { onDelete: 'restrict' })
      .notNull(),
    invoiceNumber: text('invoice_number').notNull(),
    billingPeriod: text('billing_period').notNull(),
    periodStart: timestamp('period_start').notNull(),
    periodEnd: timestamp('period_end').notNull(),
    dueDate: timestamp('due_date').notNull(),
    status: text('status').notNull().default('ISSUED'),
    currency: text('currency').notNull().default('INR'),
    billablePropertiesCount: integer('billable_properties_count').notNull().default(1),
    billableBedsCount: integer('billable_beds_count').notNull().default(0),
    subtotalPaise: bigint('subtotal_paise', { mode: 'bigint' }).notNull(),
    annualDiscountPaise: bigint('annual_discount_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    couponDiscountPaise: bigint('coupon_discount_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    taxableAmountPaise: bigint('taxable_amount_paise', { mode: 'bigint' }).notNull(),
    taxPaise: bigint('tax_paise', { mode: 'bigint' }).notNull().default(sql`0`),
    totalPaise: bigint('total_paise', { mode: 'bigint' }).notNull(),
    paidPaise: bigint('paid_paise', { mode: 'bigint' }).notNull().default(sql`0`),
    pricingSnapshotJson: jsonb('pricing_snapshot_json').$type<Record<string, unknown>>().notNull(),
    couponSnapshotJson: jsonb('coupon_snapshot_json').$type<Record<string, unknown> | null>(),
    idempotencyKey: text('idempotency_key').notNull(),
    issuedAt: timestamp('issued_at').defaultNow().notNull(),
    paidAt: timestamp('paid_at'),
    voidedAt: timestamp('voided_at'),
    notes: text('notes'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check(
      'subscription_invoices_billing_period_check',
      sql`${table.billingPeriod} IN ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM')`
    ),
    check(
      'subscription_invoices_status_check',
      sql`${table.status} IN ('DRAFT', 'ISSUED', 'PAID', 'PARTIALLY_PAID', 'PAST_DUE', 'VOID', 'REFUNDED')`
    ),
    check(
      'subscription_invoices_counts_check',
      sql`${table.billablePropertiesCount} >= 0 AND ${table.billableBedsCount} >= 0`
    ),
    check(
      'subscription_invoices_money_nonnegative_check',
      sql`${table.subtotalPaise} >= 0
        AND ${table.annualDiscountPaise} >= 0
        AND ${table.couponDiscountPaise} >= 0
        AND ${table.taxableAmountPaise} >= 0
        AND ${table.taxPaise} >= 0
        AND ${table.totalPaise} >= 0
        AND ${table.paidPaise} >= 0`
    ),
    uniqueIndex('subscription_invoices_number_idx').on(table.invoiceNumber),
    uniqueIndex('subscription_invoices_org_idempotency_idx').on(
      table.organizationId,
      table.idempotencyKey
    ),
    index('subscription_invoices_org_status_idx').on(table.organizationId, table.status),
    index('subscription_invoices_sub_idx').on(table.subscriptionId),
  ]
);

export const subscriptionInvoiceLineItems = pgTable(
  'subscription_invoice_line_items',
  {
    id: serial('id').primaryKey(),
    subscriptionInvoiceId: integer('subscription_invoice_id')
      .references(() => subscriptionInvoices.id, { onDelete: 'cascade' })
      .notNull(),
    lineType: text('line_type').notNull(),
    description: text('description').notNull(),
    quantity: integer('quantity').notNull(),
    unitAmountPaise: bigint('unit_amount_paise', { mode: 'bigint' }).notNull(),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check('subscription_invoice_line_items_qty_check', sql`${table.quantity} >= 0`),
    index('subscription_invoice_line_items_invoice_idx').on(
      table.subscriptionInvoiceId,
      table.sortOrder
    ),
  ]
);

export const couponRedemptions = pgTable(
  'coupon_redemptions',
  {
    id: serial('id').primaryKey(),
    couponId: integer('coupon_id')
      .references(() => coupons.id, { onDelete: 'restrict' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    subscriptionId: integer('subscription_id').references(() => subscriptions.id, {
      onDelete: 'restrict',
    }),
    subscriptionInvoiceId: integer('subscription_invoice_id').references(
      () => subscriptionInvoices.id,
      { onDelete: 'restrict' }
    ),
    discountAppliedPaise: bigint('discount_applied_paise', { mode: 'bigint' }).notNull(),
    subtotalBeforeDiscountPaise: bigint('subtotal_before_discount_paise', {
      mode: 'bigint',
    }).notNull(),
    status: text('status').notNull().default('APPLIED'),
    idempotencyKey: text('idempotency_key').notNull(),
    redeemedByUserId: integer('redeemed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    redeemedAt: timestamp('redeemed_at').defaultNow().notNull(),
    reversedAt: timestamp('reversed_at'),
    reversalReason: text('reversal_reason'),
  },
  (table) => [
    check(
      'coupon_redemptions_money_check',
      sql`${table.discountAppliedPaise} >= 0
        AND ${table.subtotalBeforeDiscountPaise} >= 0
        AND ${table.discountAppliedPaise} <= ${table.subtotalBeforeDiscountPaise}`
    ),
    check('coupon_redemptions_status_check', sql`${table.status} IN ('APPLIED', 'REVERSED')`),
    uniqueIndex('coupon_redemptions_org_idempotency_idx').on(
      table.organizationId,
      table.idempotencyKey
    ),
    uniqueIndex('coupon_redemptions_coupon_invoice_idx')
      .on(table.couponId, table.subscriptionInvoiceId)
      .where(sql`${table.subscriptionInvoiceId} IS NOT NULL AND ${table.status} = 'APPLIED'`),
    index('coupon_redemptions_coupon_org_idx').on(table.couponId, table.organizationId),
    index('coupon_redemptions_org_idx').on(table.organizationId, table.redeemedAt),
  ]
);

export const subscriptionPaymentAttempts = pgTable(
  'subscription_payment_attempts',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    subscriptionId: integer('subscription_id')
      .references(() => subscriptions.id, { onDelete: 'restrict' })
      .notNull(),
    subscriptionInvoiceId: integer('subscription_invoice_id')
      .references(() => subscriptionInvoices.id, { onDelete: 'restrict' })
      .notNull(),
    provider: text('provider').notNull().default('SANDBOX'),
    providerOrderId: text('provider_order_id'),
    providerPaymentId: text('provider_payment_id'),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    currency: text('currency').notNull().default('INR'),
    status: text('status').notNull().default('CREATED'),
    attemptNumber: integer('attempt_number').notNull().default(1),
    failureCode: text('failure_code'),
    failureReason: text('failure_reason'),
    nextRetryAt: timestamp('next_retry_at'),
    idempotencyKey: text('idempotency_key').notNull(),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
    initiatedByUserId: integer('initiated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check(
      'sub_payment_attempts_provider_check',
      sql`${table.provider} IN ('SANDBOX', 'RAZORPAY', 'PAYTM', 'MANUAL_ADMIN')`
    ),
    check('sub_payment_attempts_amount_check', sql`${table.amountPaise} > 0`),
    check(
      'sub_payment_attempts_status_check',
      sql`${table.status} IN ('CREATED', 'PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'REFUNDED')`
    ),
    check('sub_payment_attempts_attempt_num_check', sql`${table.attemptNumber} >= 1`),
    uniqueIndex('sub_payment_attempts_org_idempotency_idx').on(
      table.organizationId,
      table.idempotencyKey
    ),
    index('sub_payment_attempts_invoice_idx').on(table.subscriptionInvoiceId, table.status),
    index('sub_payment_attempts_provider_order_idx').on(table.provider, table.providerOrderId),
    uniqueIndex('sub_payment_attempts_provider_order_unique_idx')
      .on(table.provider, table.providerOrderId)
      .where(sql`${table.providerOrderId} IS NOT NULL`),
    uniqueIndex('sub_payment_attempts_provider_payment_unique_idx')
      .on(table.provider, table.providerPaymentId)
      .where(sql`${table.providerPaymentId} IS NOT NULL`),
  ]
);

export const subscriptionRefunds = pgTable(
  'subscription_refunds',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    subscriptionInvoiceId: integer('subscription_invoice_id')
      .references(() => subscriptionInvoices.id, { onDelete: 'restrict' })
      .notNull(),
    paymentAttemptId: integer('payment_attempt_id')
      .references(() => subscriptionPaymentAttempts.id, { onDelete: 'restrict' })
      .notNull(),
    provider: text('provider').notNull().default('SANDBOX'),
    providerRefundId: text('provider_refund_id'),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    status: text('status').notNull().default('PENDING'),
    reason: text('reason').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    initiatedByUserId: integer('initiated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    processedAt: timestamp('processed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check('subscription_refunds_amount_check', sql`${table.amountPaise} > 0`),
    check(
      'subscription_refunds_provider_check',
      sql`${table.provider} IN ('SANDBOX', 'RAZORPAY', 'PAYTM', 'MANUAL_ADMIN')`
    ),
    check(
      'subscription_refunds_status_check',
      sql`${table.status} IN ('PENDING', 'SUCCEEDED', 'FAILED')`
    ),
    uniqueIndex('subscription_refunds_org_idempotency_idx').on(
      table.organizationId,
      table.idempotencyKey
    ),
    index('subscription_refunds_invoice_idx').on(table.subscriptionInvoiceId),
  ]
);

export const paymentWebhookEvents = pgTable(
  'payment_webhook_events',
  {
    id: serial('id').primaryKey(),
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    signatureVerified: boolean('signature_verified').notNull().default(false),
    processingStatus: text('processing_status').notNull().default('RECEIVED'),
    payloadHash: text('payload_hash').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull(),
    errorMessage: text('error_message'),
    receivedAt: timestamp('received_at').defaultNow().notNull(),
    processedAt: timestamp('processed_at'),
  },
  (table) => [
    check(
      'payment_webhook_events_provider_check',
      sql`${table.provider} IN ('SANDBOX', 'RAZORPAY', 'PAYTM')`
    ),
    check(
      'payment_webhook_events_status_check',
      sql`${table.processingStatus} IN ('RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED')`
    ),
    uniqueIndex('payment_webhook_events_provider_event_idx').on(table.provider, table.eventId),
    index('payment_webhook_events_received_idx').on(table.receivedAt),
  ]
);

export const platformDemoLeads = pgTable(
  'platform_demo_leads',
  {
    id: serial('id').primaryKey(),
    hostelName: text('hostel_name').notNull(),
    contactName: text('contact_name').notNull(),
    email: text('email').notNull(),
    phone: text('phone').notNull(),
    city: text('city').notNull(),
    estimatedBedCount: integer('estimated_bed_count').notNull(),
    contactPreference: text('contact_preference').notNull().default('PHONE'),
    status: text('status').notNull().default('NEW'),
    followUpStatus: text('follow_up_status').notNull().default('PENDING'),
    followUpAt: timestamp('follow_up_at'),
    internalNotes: text('internal_notes').notNull().default(''),
    source: text('source').notNull().default('PUBLIC_DEMO_FORM'),
    requestedAccountTier: text('requested_account_tier').notNull().default('LISTING_AND_SOFTWARE'),
    submissionFingerprint: text('submission_fingerprint').notNull(),
    convertedOrganizationId: integer('converted_organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    convertedByUserId: integer('converted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    convertedAt: timestamp('converted_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('platform_demo_leads_beds_check', sql`${table.estimatedBedCount} >= 0`),
    check(
      'platform_demo_leads_contact_pref_check',
      sql`${table.contactPreference} IN ('PHONE', 'WHATSAPP', 'EMAIL')`
    ),
    check(
      'platform_demo_leads_status_check',
      sql`${table.status} IN ('NEW', 'CONTACTED', 'DEMO_SCHEDULED', 'CONVERTED', 'REJECTED', 'LOST')`
    ),
    check(
      'platform_demo_leads_requested_tier_check',
      sql`${table.requestedAccountTier} IN ('LISTING_ONLY', 'LISTING_AND_SOFTWARE')`
    ),
    index('platform_demo_leads_status_idx').on(table.status, table.createdAt),
    index('platform_demo_leads_email_idx').on(table.email),
    index('platform_demo_leads_fingerprint_idx').on(table.submissionFingerprint, table.createdAt),
  ]
);

export const platformDemoLeadEvents = pgTable(
  'platform_demo_lead_events',
  {
    id: serial('id').primaryKey(),
    leadId: integer('lead_id')
      .references(() => platformDemoLeads.id, { onDelete: 'cascade' })
      .notNull(),
    eventType: text('event_type').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    note: text('note'),
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('platform_demo_lead_events_lead_idx').on(table.leadId, table.createdAt)]
);

export const notificationPricingRules = pgTable(
  'notification_pricing_rules',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    provider: text('provider').notNull(),
    channel: text('channel').notNull(),
    messageCategory: text('message_category').notNull(),
    fundingSource: text('funding_source').notNull().default('PLATFORM'),
    unitCostPaise: bigint('unit_cost_paise', { mode: 'bigint' }).notNull().default(sql`0`),
    customerChargePaise: bigint('customer_charge_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    includedAllowancePerMonth: integer('included_allowance_per_month').notNull().default(0),
    freeQuotaPerBedPerMonth: integer('free_quota_per_bed_per_month').notNull().default(0),
    overagePricingConfirmed: boolean('overage_pricing_confirmed').notNull().default(false),
    effectiveFrom: timestamp('effective_from').defaultNow().notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check(
      'notification_pricing_provider_check',
      sql`${table.provider} IN ('RESEND', 'META_WHATSAPP', 'IN_APP')`
    ),
    check(
      'notification_pricing_channel_check',
      sql`${table.channel} IN ('EMAIL', 'WHATSAPP', 'IN_APP')`
    ),
    check(
      'notification_pricing_funding_check',
      sql`${table.fundingSource} IN ('PLATFORM', 'OWNER', 'FREE')`
    ),
    check(
      'notification_pricing_money_check',
      sql`${table.unitCostPaise} >= 0
        AND ${table.customerChargePaise} >= 0
        AND ${table.includedAllowancePerMonth} >= 0
        AND ${table.freeQuotaPerBedPerMonth} >= 0`
    ),
    index('notification_pricing_rules_lookup_idx').on(
      table.organizationId,
      table.channel,
      table.messageCategory,
      table.isActive
    ),
  ]
);

export const ownerWallets = pgTable(
  'owner_wallets',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    balancePaise: bigint('balance_paise', { mode: 'bigint' }).notNull().default(sql`0`),
    reservedBalancePaise: bigint('reserved_balance_paise', { mode: 'bigint' }).notNull().default(sql`0`),
    minimumBalancePaise: bigint('minimum_balance_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`10000`),
    lowBalanceThresholdPaise: bigint('low_balance_threshold_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`10000`),
    currency: text('currency').notNull().default('INR'),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check(
      'owner_wallets_balance_nonnegative_check',
      sql`${table.balancePaise} >= 0
        AND ${table.reservedBalancePaise} >= 0
        AND ${table.reservedBalancePaise} <= ${table.balancePaise}
        AND ${table.minimumBalancePaise} >= 0
        AND ${table.lowBalanceThresholdPaise} >= 0`
    ),
    check('owner_wallets_status_check', sql`${table.status} IN ('ACTIVE', 'PAUSED', 'FROZEN')`),
    uniqueIndex('owner_wallets_org_idx').on(table.organizationId),
    uniqueIndex('owner_wallets_id_org_unique').on(table.id, table.organizationId),
  ]
);

export const notificationUsageLedger = pgTable(
  'notification_usage_ledger',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    outboxId: integer('outbox_id').references(() => notificationOutbox.id, { onDelete: 'set null' }),
    pricingRuleId: integer('pricing_rule_id').references(() => notificationPricingRules.id, { onDelete: 'set null' }),
    channel: text('channel').notNull(),
    provider: text('provider').notNull(),
    messageCategory: text('message_category').notNull(),
    fundingSource: text('funding_source').notNull(),
    unitQuantity: integer('unit_quantity').notNull().default(1),
    providerCostPaise: bigint('provider_cost_paise', { mode: 'bigint' }).notNull().default(sql`0`),
    customerChargePaise: bigint('customer_charge_paise', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    deliveryState: text('delivery_state').notNull(),
    retryCount: integer('retry_count').notNull().default(0),
    billingStatus: text('billing_status').notNull().default('RECORDED'),
    idempotencyKey: text('idempotency_key').notNull(),
    recordedAt: timestamp('recorded_at').defaultNow().notNull(),
  },
  (table) => [
    check(
      'notification_usage_channel_check',
      sql`${table.channel} IN ('EMAIL', 'WHATSAPP', 'IN_APP')`
    ),
    check(
      'notification_usage_provider_check',
      sql`${table.provider} IN ('RESEND', 'META_WHATSAPP', 'IN_APP')`
    ),
    check(
      'notification_usage_funding_check',
      sql`${table.fundingSource} IN ('PLATFORM', 'OWNER', 'FREE')`
    ),
    check(
      'notification_usage_money_check',
      sql`${table.unitQuantity} >= 0
        AND ${table.providerCostPaise} >= 0
        AND ${table.customerChargePaise} >= 0
        AND ${table.retryCount} >= 0`
    ),
    check(
      'notification_usage_billing_status_check',
      sql`${table.billingStatus} IN ('RECORDED', 'DEDUCTED', 'FREE_QUOTA', 'PLATFORM_FUNDED', 'INSUFFICIENT_BALANCE', 'WAIVED')`
    ),
    uniqueIndex('notification_usage_ledger_idempotency_idx').on(table.idempotencyKey),
    uniqueIndex('notification_usage_ledger_outbox_idx')
      .on(table.outboxId)
      .where(sql`${table.outboxId} IS NOT NULL`),
    index('notification_usage_ledger_org_recorded_idx').on(table.organizationId, table.recordedAt),
  ]
);

export const walletTransactions = pgTable(
  'wallet_transactions',
  {
    id: serial('id').primaryKey(),
    walletId: integer('wallet_id')
      .references(() => ownerWallets.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    transactionType: text('transaction_type').notNull(),
    direction: text('direction').notNull(),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    balanceAfterPaise: bigint('balance_after_paise', { mode: 'bigint' }).notNull(),
    reason: text('reason').notNull(),
    usageLedgerId: integer('usage_ledger_id').references(() => notificationUsageLedger.id, {
      onDelete: 'set null',
    }),
    idempotencyKey: text('idempotency_key').notNull(),
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check(
      'wallet_transactions_type_check',
      sql`${table.transactionType} IN ('CREDIT', 'DEBIT', 'ADMIN_ADJUSTMENT', 'REFUND', 'USAGE_DEDUCTION', 'RESERVATION', 'RESERVATION_RELEASE')`
    ),
    check('wallet_transactions_direction_check', sql`${table.direction} IN ('CREDIT', 'DEBIT')`),
    check(
      'wallet_transactions_money_check',
      sql`${table.amountPaise} > 0 AND ${table.balanceAfterPaise} >= 0`
    ),
    uniqueIndex('wallet_transactions_org_idempotency_idx').on(
      table.organizationId,
      table.idempotencyKey
    ),
    uniqueIndex('wallet_transactions_id_org_wallet_unique').on(table.id, table.organizationId, table.walletId),
    index('wallet_transactions_wallet_created_idx').on(table.walletId, table.createdAt),
  ]
);

export const notificationWalletRechargeOrders = pgTable(
  'notification_wallet_recharge_orders',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, { onDelete: 'restrict' }).notNull(),
    walletId: integer('wallet_id').notNull(),
    initiatedByUserId: integer('initiated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    merchantOrderId: text('merchant_order_id').notNull(),
    provider: text('provider').notNull(),
    providerOrderId: text('provider_order_id'),
    providerPaymentId: text('provider_payment_id'),
    providerRefundId: text('provider_refund_id'),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    currency: text('currency').notNull().default('INR'),
    refundAmountPaise: bigint('refund_amount_paise', { mode: 'bigint' }).notNull().default(sql`0`),
    status: text('status').notNull().default('CREATED'),
    idempotencyKey: text('idempotency_key').notNull(),
    nextReconcileAt: timestamp('next_reconcile_at'),
    lastErrorCode: text('last_error_code'),
    walletTransactionId: integer('wallet_transaction_id'),
    refundWalletTransactionId: integer('refund_wallet_transaction_id'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
    confirmedAt: timestamp('confirmed_at'),
    expiredAt: timestamp('expired_at'),
    refundedAt: timestamp('refunded_at'),
  },
  (table) => [
    foreignKey({ columns: [table.walletId, table.organizationId], foreignColumns: [ownerWallets.id, ownerWallets.organizationId], name: 'notification_wallet_recharge_wallet_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [table.walletTransactionId, table.organizationId, table.walletId], foreignColumns: [walletTransactions.id, walletTransactions.organizationId, walletTransactions.walletId], name: 'notification_wallet_recharge_credit_transaction_owner_fk' }).onDelete('restrict'),
    foreignKey({ columns: [table.refundWalletTransactionId, table.organizationId, table.walletId], foreignColumns: [walletTransactions.id, walletTransactions.organizationId, walletTransactions.walletId], name: 'notification_wallet_recharge_refund_transaction_owner_fk' }).onDelete('restrict'),
    check('notification_wallet_recharge_amount_check', sql`${table.amountPaise} > 0 AND ${table.refundAmountPaise} >= 0 AND ${table.refundAmountPaise} <= ${table.amountPaise}`),
    check('notification_wallet_recharge_currency_check', sql`${table.currency} = 'INR'`),
    check('notification_wallet_recharge_provider_check', sql`${table.provider} IN ('PAYTM', 'RAZORPAY', 'SANDBOX')`),
    check('notification_wallet_recharge_status_check', sql`${table.status} IN ('CREATED', 'INITIATION_UNKNOWN', 'PENDING', 'CONFIRMED', 'FAILED', 'EXPIRED', 'REFUND_PENDING', 'REFUND_UNKNOWN', 'REFUNDED')`),
    uniqueIndex('notification_wallet_recharge_merchant_order_idx').on(table.merchantOrderId),
    uniqueIndex('notification_wallet_recharge_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
    uniqueIndex('notification_wallet_recharge_provider_order_idx').on(table.provider, table.providerOrderId).where(sql`${table.providerOrderId} IS NOT NULL`),
    uniqueIndex('notification_wallet_recharge_provider_payment_idx').on(table.provider, table.providerPaymentId).where(sql`${table.providerPaymentId} IS NOT NULL`),
    uniqueIndex('notification_wallet_recharge_credit_tx_idx').on(table.walletTransactionId).where(sql`${table.walletTransactionId} IS NOT NULL`),
    uniqueIndex('notification_wallet_recharge_refund_tx_idx').on(table.refundWalletTransactionId).where(sql`${table.refundWalletTransactionId} IS NOT NULL`),
    index('notification_wallet_recharge_org_created_idx').on(table.organizationId, table.createdAt),
    index('notification_wallet_recharge_reconcile_idx').on(table.status, table.nextReconcileAt),
  ]
);

export const notificationDeliveryReservations = pgTable(
  'notification_delivery_reservations',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, { onDelete: 'cascade' }).notNull(),
    outboxId: integer('outbox_id').references(() => notificationOutbox.id, { onDelete: 'cascade' }).notNull(),
    walletId: integer('wallet_id').references(() => ownerWallets.id, { onDelete: 'set null' }),
    pricingRuleId: integer('pricing_rule_id').references(() => notificationPricingRules.id, { onDelete: 'set null' }),
    fundingSource: text('funding_source').notNull(),
    providerCostPaise: bigint('provider_cost_paise', { mode: 'bigint' }).notNull(),
    customerChargePaise: bigint('customer_charge_paise', { mode: 'bigint' }).notNull(),
    status: text('status').notNull().default('RESERVED'),
    idempotencyKey: text('idempotency_key').notNull(),
    reason: text('reason').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
    resolvedAt: timestamp('resolved_at'),
  },
  (table) => [
    check('notification_delivery_reservation_funding_check', sql`${table.fundingSource} IN ('PLATFORM', 'OWNER', 'FREE')`),
    check('notification_delivery_reservation_money_check', sql`${table.providerCostPaise} >= 0 AND ${table.customerChargePaise} >= 0`),
    check('notification_delivery_reservation_status_check', sql`${table.status} IN ('RESERVED', 'UNKNOWN', 'CAPTURED', 'RELEASED')`),
    uniqueIndex('notification_delivery_reservation_outbox_idx').on(table.outboxId),
    uniqueIndex('notification_delivery_reservation_idempotency_idx').on(table.idempotencyKey),
    index('notification_delivery_reservation_org_status_idx').on(table.organizationId, table.status),
  ]
);

export const notificationReconciliationActions = pgTable(
  'notification_reconciliation_actions',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, { onDelete: 'cascade' }).notNull(),
    outboxId: integer('outbox_id').references(() => notificationOutbox.id, { onDelete: 'set null' }),
    reservationId: integer('reservation_id').references(() => notificationDeliveryReservations.id, { onDelete: 'set null' }),
    usageLedgerId: integer('usage_ledger_id').references(() => notificationUsageLedger.id, { onDelete: 'set null' }),
    walletTransactionId: integer('wallet_transaction_id').references(() => walletTransactions.id, { onDelete: 'set null' }),
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    reason: text('reason').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
    beforeAfter: jsonb('before_after').$type<Record<string, unknown>>().notNull().default({}),
    result: text('result').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check('notification_reconciliation_action_check', sql`${table.action} IN ('CAPTURE_CONFIRMED', 'RELEASE_CONFIRMED_FAILURE', 'LINK_CAPTURE_TRANSACTION', 'COMPENSATING_CREDIT', 'COMPENSATING_DEBIT', 'MARK_INVESTIGATION')`),
    uniqueIndex('notification_reconciliation_idempotency_idx').on(table.idempotencyKey),
    index('notification_reconciliation_org_created_idx').on(table.organizationId, table.createdAt),
  ]
);

export const notificationCampaigns = pgTable(
  'notification_campaigns',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, { onDelete: 'restrict' }).notNull(),
    createdByUserId: integer('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    messageCategory: text('message_category').notNull(),
    channel: text('channel').notNull(),
    status: text('status').notNull().default('PREVIEWED'),
    idempotencyKey: text('idempotency_key').notNull(),
    recipientSnapshotHash: text('recipient_snapshot_hash').notNull(),
    quoteExpiresAt: timestamp('quote_expires_at').notNull(),
    pricingSnapshotJson: jsonb('pricing_snapshot_json').$type<Record<string, unknown>>().notNull(),
    recipientCount: integer('recipient_count').notNull(),
    includedCount: integer('included_count').notNull().default(0),
    customerChargePaise: bigint('customer_charge_paise', { mode: 'bigint' }).notNull(),
    providerCostPaise: bigint('provider_cost_paise', { mode: 'bigint' }).notNull(),
    capturedChargePaise: bigint('captured_charge_paise', { mode: 'bigint' }).notNull().default(sql`0`),
    releasedChargePaise: bigint('released_charge_paise', { mode: 'bigint' }).notNull().default(sql`0`),
    confirmedByUserId: integer('confirmed_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    confirmedAt: timestamp('confirmed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('notification_campaign_category_check', sql`${table.messageCategory} = 'RENT_REMINDER'`),
    check('notification_campaign_channel_check', sql`${table.channel} IN ('EMAIL', 'WHATSAPP')`),
    check('notification_campaign_status_check', sql`${table.status} IN ('PREVIEWED', 'CONFIRMED', 'DISPATCHING', 'COMPLETED', 'PARTIAL', 'CANCELLED', 'EXPIRED')`),
    check('notification_campaign_money_check', sql`${table.recipientCount} >= 0 AND ${table.includedCount} >= 0 AND ${table.customerChargePaise} >= 0 AND ${table.providerCostPaise} >= 0 AND ${table.capturedChargePaise} >= 0 AND ${table.releasedChargePaise} >= 0`),
    uniqueIndex('notification_campaign_org_idempotency_idx').on(table.organizationId, table.idempotencyKey),
    index('notification_campaign_org_created_idx').on(table.organizationId, table.createdAt),
    index('notification_campaign_status_updated_idx').on(table.status, table.updatedAt),
  ]
);

export const notificationCampaignRecipients = pgTable(
  'notification_campaign_recipients',
  {
    id: serial('id').primaryKey(),
    campaignId: integer('campaign_id').references(() => notificationCampaigns.id, { onDelete: 'cascade' }).notNull(),
    tenantId: integer('tenant_id').references(() => tenants.id, { onDelete: 'restrict' }).notNull(),
    invoiceId: integer('invoice_id').references(() => invoices.id, { onDelete: 'restrict' }).notNull(),
    channel: text('channel').notNull(),
    pricingRuleId: integer('pricing_rule_id').references(() => notificationPricingRules.id, { onDelete: 'set null' }),
    fundingSource: text('funding_source').notNull(),
    providerCostPaise: bigint('provider_cost_paise', { mode: 'bigint' }).notNull(),
    customerChargePaise: bigint('customer_charge_paise', { mode: 'bigint' }).notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    outboxId: integer('outbox_id').references(() => notificationOutbox.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('PREVIEWED'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('notification_campaign_recipient_channel_check', sql`${table.channel} IN ('EMAIL', 'WHATSAPP')`),
    check('notification_campaign_recipient_funding_check', sql`${table.fundingSource} IN ('OWNER', 'FREE', 'PLATFORM')`),
    check('notification_campaign_recipient_status_check', sql`${table.status} IN ('PREVIEWED', 'QUEUED', 'SENT', 'FAILED', 'UNKNOWN', 'SKIPPED')`),
    check('notification_campaign_recipient_money_check', sql`${table.providerCostPaise} >= 0 AND ${table.customerChargePaise} >= 0`),
    uniqueIndex('notification_campaign_recipient_once_idx').on(table.campaignId, table.tenantId, table.invoiceId, table.channel),
    uniqueIndex('notification_campaign_recipient_idempotency_idx').on(table.idempotencyKey),
    uniqueIndex('notification_campaign_recipient_outbox_idx').on(table.outboxId).where(sql`${table.outboxId} IS NOT NULL`),
    index('notification_campaign_recipient_campaign_status_idx').on(table.campaignId, table.status),
    index('notification_campaign_recipient_tenant_invoice_idx').on(table.tenantId, table.invoiceId),
  ]
);

// Commercial Platform Relations
export const pricingRulesRelations = relations(pricingRules, ({ one, many }) => ({
  createdBy: one(users, {
    fields: [pricingRules.createdByUserId],
    references: [users.id],
    relationName: 'pricingRuleCreatedBy',
  }),
  publishedBy: one(users, {
    fields: [pricingRules.publishedByUserId],
    references: [users.id],
    relationName: 'pricingRulePublishedBy',
  }),
  organizationAssignments: many(organizationPricingAssignments),
}));

export const organizationPricingAssignmentsRelations = relations(
  organizationPricingAssignments,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [organizationPricingAssignments.organizationId],
      references: [organizations.id],
    }),
    rule: one(pricingRules, {
      fields: [organizationPricingAssignments.ruleId],
      references: [pricingRules.ruleId],
    }),
  })
);

export const couponsRelations = relations(coupons, ({ many }) => ({
  organizationAssignments: many(organizationCouponAssignments),
  redemptions: many(couponRedemptions),
}));

export const couponRedemptionsRelations = relations(couponRedemptions, ({ one }) => ({
  coupon: one(coupons, {
    fields: [couponRedemptions.couponId],
    references: [coupons.id],
  }),
  organization: one(organizations, {
    fields: [couponRedemptions.organizationId],
    references: [organizations.id],
  }),
  subscriptionInvoice: one(subscriptionInvoices, {
    fields: [couponRedemptions.subscriptionInvoiceId],
    references: [subscriptionInvoices.id],
  }),
}));

export const subscriptionsRelations = relations(subscriptions, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [subscriptions.organizationId],
    references: [organizations.id],
  }),
  pricingRule: one(pricingRules, {
    fields: [subscriptions.pricingRuleId],
    references: [pricingRules.ruleId],
  }),
  events: many(subscriptionEvents),
  invoices: many(subscriptionInvoices),
}));

export const subscriptionInvoicesRelations = relations(
  subscriptionInvoices,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [subscriptionInvoices.organizationId],
      references: [organizations.id],
    }),
    subscription: one(subscriptions, {
      fields: [subscriptionInvoices.subscriptionId],
      references: [subscriptions.id],
    }),
    lineItems: many(subscriptionInvoiceLineItems),
    paymentAttempts: many(subscriptionPaymentAttempts),
  })
);

export const ownerWalletsRelations = relations(ownerWallets, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [ownerWallets.organizationId],
    references: [organizations.id],
  }),
  transactions: many(walletTransactions),
}));

export const organizationWhatsappConfigs = pgTable(
  'organization_whatsapp_configs',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    wabaId: text('waba_id').notNull(),
    phoneNumberId: text('phone_number_id').notNull(),
    displayPhoneNumber: text('display_phone_number').notNull().default(''),
    verifiedName: text('verified_name'),
    encryptedAccessToken: text('encrypted_access_token').notNull(),
    isCoexistence: boolean('is_coexistence').notNull().default(false),
    usePlatformFallback: boolean('use_platform_fallback').notNull().default(true),
    status: text('status').notNull().default('CONNECTED'),
    qualityRating: text('quality_rating').notNull().default('UNKNOWN'),
    connectedAt: timestamp('connected_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('organization_whatsapp_configs_org_unique_idx').on(table.organizationId),
    uniqueIndex('organization_whatsapp_configs_phone_unique_idx').on(table.phoneNumberId),
    index('organization_whatsapp_configs_waba_idx').on(table.wabaId),
    check(
      'organization_whatsapp_configs_status_check',
      sql`${table.status} IN ('CONNECTED', 'DISCONNECTED', 'RESTRICTED', 'ERROR')`
    ),
    check(
      'organization_whatsapp_configs_quality_check',
      sql`${table.qualityRating} IN ('GREEN', 'YELLOW', 'RED', 'UNKNOWN')`
    ),
  ]
);

export const organizationWhatsappConfigsRelations = relations(
  organizationWhatsappConfigs,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [organizationWhatsappConfigs.organizationId],
      references: [organizations.id],
    }),
  })
);

export const propertyReviews = pgTable(
  'property_reviews',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    propertyId: integer('property_id')
      .references(() => properties.id, { onDelete: 'cascade' })
      .notNull(),
    reviewerUserId: integer('reviewer_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewerName: text('reviewer_name').notNull(),
    stayDurationLabel: text('stay_duration_label').notNull().default('Verified Resident'),
    rating: integer('rating').notNull(),
    title: text('title').notNull().default(''),
    comment: text('comment').notNull(),
    isVerifiedStay: boolean('is_verified_stay').notNull().default(false),
    moderationStatus: text('moderation_status').notNull().default('APPROVED'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('property_reviews_property_status_idx').on(
      table.propertyId,
      table.moderationStatus,
      table.createdAt
    ),
    index('property_reviews_org_idx').on(table.organizationId),
    uniqueIndex('property_reviews_property_user_unique_idx')
      .on(table.propertyId, table.reviewerUserId)
      .where(sql`${table.reviewerUserId} IS NOT NULL`),
    check('property_reviews_rating_check', sql`${table.rating} >= 1 AND ${table.rating} <= 5`),
    check(
      'property_reviews_moderation_check',
      sql`${table.moderationStatus} IN ('APPROVED', 'PENDING', 'HIDDEN')`
    ),
  ]
);

export const propertyReviewsRelations = relations(propertyReviews, ({ one }) => ({
  organization: one(organizations, {
    fields: [propertyReviews.organizationId],
    references: [organizations.id],
  }),
  property: one(properties, {
    fields: [propertyReviews.propertyId],
    references: [properties.id],
  }),
  reviewer: one(users, {
    fields: [propertyReviews.reviewerUserId],
    references: [users.id],
  }),
}));

export const hostelClaimRequests = pgTable(
  'hostel_claim_requests',
  {
    id: serial('id').primaryKey(),
    propertyId: integer('property_id')
      .references(() => properties.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    claimantName: text('claimant_name').notNull(),
    claimantEmail: text('claimant_email').notNull(),
    claimantPhone: text('claimant_phone').notNull(),
    verificationNote: text('verification_note').notNull().default(''),
    requestedAccountTier: text('requested_account_tier').notNull().default('LISTING_ONLY'),
    status: text('status').notNull().default('PENDING'),
    reviewedByUserId: integer('reviewed_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    invitationId: integer('invitation_id').references(() => invitations.id, {
      onDelete: 'set null',
    }),
    idempotencyKey: text('idempotency_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('hostel_claim_requests_property_idx').on(table.propertyId, table.status),
    index('hostel_claim_requests_org_idx').on(table.organizationId, table.status),
    index('hostel_claim_requests_created_idx').on(table.createdAt),
    uniqueIndex('hostel_claim_requests_property_idempotency_idx').on(
      table.propertyId,
      table.idempotencyKey
    ),
    uniqueIndex('hostel_claim_requests_active_email_unique_idx')
      .on(table.propertyId, sql`lower(trim(${table.claimantEmail}))`)
      .where(sql`${table.status} IN ('PENDING', 'INVITATION_SENT')`),
    check(
      'hostel_claim_requests_tier_check',
      sql`${table.requestedAccountTier} IN ('LISTING_ONLY', 'LISTING_AND_SOFTWARE')`
    ),
    check(
      'hostel_claim_requests_status_check',
      sql`${table.status} IN ('PENDING', 'INVITATION_SENT', 'APPROVED', 'REJECTED')`
    ),
  ]
);

export const hostelClaimRequestsRelations = relations(hostelClaimRequests, ({ one }) => ({
  property: one(properties, {
    fields: [hostelClaimRequests.propertyId],
    references: [properties.id],
  }),
  organization: one(organizations, {
    fields: [hostelClaimRequests.organizationId],
    references: [organizations.id],
  }),
}));

export const emailDeliveryLogs = pgTable(
  'email_delivery_logs',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id),
    actorUserId: integer('actor_user_id').references(() => users.id),
    recipientHash: text('recipient_hash').notNull(),
    emailType: text('email_type').notNull().default('OTHER'),
    channel: text('channel').notNull().default('resend'),
    status: text('status').notNull().default('RESERVED'),
    providerMessageId: text('provider_message_id'),
    errorCode: text('error_code'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check(
      'email_delivery_logs_status_check',
      sql`${table.status} IN ('RESERVED', 'SENT', 'FAILED')`
    ),
    index('email_delivery_logs_created_status_idx').on(table.createdAt, table.status),
    index('email_delivery_logs_org_created_idx').on(table.organizationId, table.createdAt),
  ]
);
