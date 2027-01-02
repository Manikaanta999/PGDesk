import { z } from 'zod';
import { validateMaskedIdNumber, validateUpiTransactionReference } from './billing.ts';
import { normalizeSocialUrl } from './socialLinks.ts';
import {
  IFSC_CODE_REGEX,
  isUploadedQrReference,
  isValidUpiVpa,
  MAX_ORGANIZATION_PAYMENT_METHODS,
} from './upiPayment.ts';
import {
  newPasswordZodField,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_VERIFY_MAX_LENGTH,
  validateNewPassword,
} from './passwordPolicy.ts';

export const indianPhoneSchema = z
  .string()
  .trim()
  .refine((val) => {
    const digits = val.replace(/\D/g, '');
    return digits.length === 10 || (digits.length === 12 && digits.startsWith('91'));
  }, 'Enter a valid 10-digit Indian mobile number');

export const platformDemoRequestSchema = z.object({
  hostelName: z.string().trim().min(2).max(120),
  contactName: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254).or(z.literal('')).default(''),
  phone: indianPhoneSchema,
  city: z.string().trim().min(2).max(100),
  estimatedBedCount: z.coerce.number().int().min(0).max(100000).default(0),
  contactPreference: z.enum(['PHONE', 'WHATSAPP', 'EMAIL']).default('PHONE'),
  currentManagementMethod: z.string().trim().max(80).optional().default(''),
  message: z.string().trim().max(500).optional().default(''),
  referralCode: z.string().trim().max(40).optional().default(''),
  requestedAccountTier: z
    .enum(['LISTING_ONLY', 'LISTING_AND_SOFTWARE'])
    .optional()
    .default('LISTING_AND_SOFTWARE'),
  source: z
    .enum(['PUBLIC_DEMO_FORM', 'PILOT_PAGE', 'PARTNER_REFERRAL'])
    .optional()
    .default('PUBLIC_DEMO_FORM'),
  consent: z.boolean().optional().default(true),
  website: z.string().max(200).optional().default(''),
});

export const roomPricingSummaryItemSchema = z.object({
  sharingType: z.enum(['SINGLE', 'DOUBLE', 'TRIPLE', 'DORM']),
  monthlyRent: z.coerce.number().int().min(500).max(200000),
  acAvailable: z.boolean().default(false),
  vacantBeds: z.coerce.number().int().min(0).max(500).optional().default(0),
});

const scaleScoreField = z.coerce.number().int().min(1, 'Select a score from 1 to 5').max(5);

export const publicPropertyReviewSchema = z.object({
  reviewerName: z.string().trim().min(2, 'Please enter your name').max(80),
  stayDurationLabel: z.string().trim().max(60).optional().default('Resident'),
  subRatings: z.object({
    food: scaleScoreField.nullable().optional(),
    ambience: scaleScoreField,
    maintenance: scaleScoreField,
    cleanliness: scaleScoreField,
    safety: scaleScoreField,
    valueForMoney: scaleScoreField,
  }),
  rating: z.coerce.number().int().min(1).max(5).optional(),
  title: z.string().trim().max(120).optional().default(''),
  comment: z.string().trim().max(800).optional().default(''),
  clientToken: z.string().trim().max(120).optional().default(''),
  website: z.string().max(0).optional().default(''),
});

export const listingSettingsUpdateSchema = z.object({
  listingMonthlyPricePaise: z.coerce.number().int().min(0).max(5000000),
  showListingPricePublicly: z.boolean(),
  leadMonetizationEnabled: z.boolean().optional(),
  freeLeadsPerMonth: z.coerce.number().int().min(0).max(100).optional(),
  leadPackCredits: z.coerce.number().int().min(1).max(200).optional(),
  leadPackPricePaise: z.coerce.number().int().min(100).max(500000).optional(),
  reason: z.string().trim().min(3, 'Enter a short audit reason (min 3 characters)').max(300),
});

export const loginSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(3, 'Email or mobile number is required')
    .max(254, 'Email or mobile number is too long'),
  password: z
    .string()
    .min(4, 'Password must be at least 4 characters')
    .max(PASSWORD_VERIFY_MAX_LENGTH, 'Password is too long'),
});

export const createPropertySchema = z.object({
  name: z.string().trim().min(2, 'Property name is required').max(120),
  address: z.string().trim().min(3, 'Hostel address must be at least 3 characters').max(250),
  locality: z.string().trim().min(2, 'Locality is required').max(80),
  city: z.string().trim().min(2, 'City is required').max(80),
  latitude: z.coerce.number().min(-90).max(90).nullable().optional(),
  longitude: z.coerce.number().min(-180).max(180).nullable().optional(),
  nearbyLandmarks: z.array(z.string().trim().min(1).max(120)).max(12).optional().default([]),
  roomPricingSummary: z.array(roomPricingSummaryItemSchema).max(10).optional().default([]),
  genderType: z.enum(['BOYS', 'GIRLS', 'COED']),
  amenities: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
  rules: z.array(z.string().trim().min(1).max(220)).max(25).default([]),
  photos: z.array(z.string().trim().min(1)).max(12).default([]),
  videos: z.array(z.string().trim().min(1)).max(4).optional().default([]),
  contactName: z.string().trim().min(2).max(80),
  contactPhone: indianPhoneSchema,
  socialLinks: z
    .object({
      instagramUrl: z
        .string()
        .trim()
        .max(250)
        .refine((v) => !v || normalizeSocialUrl('instagram', v) !== null, 'Enter a valid Instagram URL or @handle')
        .optional()
        .default(''),
      facebookUrl: z
        .string()
        .trim()
        .max(250)
        .refine((v) => !v || normalizeSocialUrl('facebook', v) !== null, 'Enter a valid Facebook URL or page name')
        .optional()
        .default(''),
      youtubeUrl: z
        .string()
        .trim()
        .max(250)
        .refine((v) => !v || normalizeSocialUrl('youtube', v) !== null, 'Enter a valid YouTube channel/video URL or @handle')
        .optional()
        .default(''),
    })
    .optional(),
  manualVacantBeds: z.coerce.number().int().min(0).max(10).nullable().optional(),
  description: z.string().trim().max(1200).default(''),
  isPublic: z.boolean().default(true),
  billingMode: z.enum(['FIXED_1ST', 'JOIN_DATE']).default('FIXED_1ST'),
  billingDay: z.coerce.number().int().min(1).max(28).default(1),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const createFloorSchema = z.object({
  name: z.string().trim().min(1, 'Floor name is required').max(60),
  floorNumber: z.coerce.number().int().min(0).max(50),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const managementPurposeSchema = z.enum([
  'OWNER_STAY',
  'WARDEN_STAFF',
  'OFFICE',
  'STORE',
  'OTHER',
]);

export const createRoomSchema = z
  .object({
    floorId: z.coerce.number().int().positive(),
    roomNumber: z.string().trim().min(1, 'Room number is required').max(20),
    roomCategory: z.enum(['RENTABLE', 'MANAGEMENT']).optional().default('RENTABLE'),
    managementPurpose: managementPurposeSchema.nullable().optional(),
    managementNote: z.string().trim().max(120).nullable().optional(),
    roomType: z.enum(['SINGLE', 'DOUBLE', 'TRIPLE', 'DORM']).optional().default('DOUBLE'),
    isAc: z.boolean().default(false),
    attachedBath: z.boolean().default(true),
    rentPerBed: z.coerce.number().int().min(0).max(200000),
    bedCount: z.coerce.number().int().min(0).max(8).optional(),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.roomCategory === 'RENTABLE') {
      if (val.rentPerBed < 1000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Minimum rent per bed for rentable rooms is ₹1,000.',
          path: ['rentPerBed'],
        });
      }
      if (val.bedCount !== undefined && val.bedCount < 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Rentable rooms require at least 1 bed.',
          path: ['bedCount'],
        });
      }
    }
  });

export const updateRoomCapacitySchema = z.object({
  capacity: z.coerce.number().int().min(1).max(8),
});

export const updateRoomSchema = z
  .object({
    floorId: z.coerce.number().int().positive().optional(),
    roomNumber: z.string().trim().min(1, 'Room number is required').max(20),
    roomType: z.enum(['SINGLE', 'DOUBLE', 'TRIPLE', 'DORM']).optional().default('DOUBLE'),
    roomCategory: z.enum(['RENTABLE', 'MANAGEMENT']).optional(),
    managementPurpose: managementPurposeSchema.nullable().optional(),
    managementNote: z.string().trim().max(120).nullable().optional(),
    isAc: z.boolean(),
    attachedBath: z.boolean(),
    rentPerBed: z.coerce.number().int().min(0).max(200000),
  })
  .superRefine((val, ctx) => {
    if (val.roomCategory !== 'MANAGEMENT' && val.rentPerBed < 1000) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Minimum rent per bed is ₹1,000',
        path: ['rentPerBed'],
      });
    }
  });

export const bulkRoomSetupItemSchema = z
  .object({
    floorNumber: z.coerce.number().int().min(0).max(50),
    floorLabel: z.string().trim().min(1).max(60).optional(),
    roomNumber: z.string().trim().min(1, 'Room number is required').max(20),
    roomCategory: z.enum(['RENTABLE', 'MANAGEMENT']).optional(),
    roomType: z
      .enum(['RENTABLE', 'MANAGEMENT', 'SINGLE', 'DOUBLE', 'TRIPLE', 'DORM'])
      .optional(),
    managementPurpose: managementPurposeSchema.nullable().optional(),
    managementNote: z.string().trim().max(120).nullable().optional(),
    sharingCapacity: z.coerce.number().int().min(0).max(8),
    defaultMonthlyRent: z.coerce.number().int().min(0).max(200000).optional().default(0),
    isAc: z.boolean().optional().default(false),
    attachedBath: z.boolean().optional().default(true),
  })
  .superRefine((val, ctx) => {
    const resolvedCategory =
      val.roomCategory ??
      (val.roomType === 'MANAGEMENT' ? 'MANAGEMENT' : 'RENTABLE');
    if (resolvedCategory === 'MANAGEMENT') {
      if (val.sharingCapacity !== 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Management room ${val.roomNumber} must have 0 billable beds.`,
          path: ['sharingCapacity'],
        });
      }
    } else {
      if (val.sharingCapacity < 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Rentable room ${val.roomNumber} must have at least 1 bed.`,
          path: ['sharingCapacity'],
        });
      }
      if ((val.defaultMonthlyRent ?? 0) < 1000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Rentable room ${val.roomNumber} requires monthly rent of at least ₹1,000.`,
          path: ['defaultMonthlyRent'],
        });
      }
    }
  });

export const bulkCreateRoomsSchema = z
  .object({
    rooms: z.array(bulkRoomSetupItemSchema).min(1, 'Add at least 1 room').max(500),
    skipExisting: z.boolean().optional().default(true),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
  })
  .superRefine((val, ctx) => {
    const seen = new Set<string>();
    for (const item of val.rooms) {
      const key = item.roomNumber.trim().toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate room number "${item.roomNumber}" in bulk payload.`,
          path: ['rooms'],
        });
        break;
      }
      seen.add(key);
    }
  });

export const convertRoomCategorySchema = z
  .object({
    roomCategory: z.enum(['RENTABLE', 'MANAGEMENT']).optional(),
    roomType: z.enum(['RENTABLE', 'MANAGEMENT']).optional(),
    managementPurpose: managementPurposeSchema.nullable().optional(),
    managementNote: z.string().trim().max(120).nullable().optional(),
    sharingCapacity: z.coerce.number().int().min(1).max(8).optional(),
    defaultMonthlyRent: z.coerce.number().int().min(1000).max(200000).optional(),
    isAc: z.boolean().optional(),
    attachedBath: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    const target = val.roomCategory ?? val.roomType;
    if (!target) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Specify roomCategory ("RENTABLE" or "MANAGEMENT").',
        path: ['roomCategory'],
      });
      return;
    }
    if (target === 'RENTABLE' && !val.sharingCapacity) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Specify sharingCapacity (1–8 beds) when converting to Rentable.',
        path: ['sharingCapacity'],
      });
    }
  });

export const updateBedStatusSchema = z.object({
  status: z.enum(['VACANT', 'OCCUPIED', 'RESERVED', 'MAINTENANCE']),
  notes: z.string().trim().max(240).optional().nullable(),
  monthlyRentOverride: z.coerce.number().int().min(1000).max(200000).optional().nullable(),
});

export const addRoomBedsSchema = z.object({
  count: z.coerce.number().int().min(1).max(8),
  monthlyRentOverride: z.coerce.number().int().min(1000).max(200000).optional().nullable(),
});

export const optionalIndianPhoneSchema = z
  .string()
  .trim()
  .optional()
  .default('')
  .refine((val) => {
    if (!val) return true;
    const digits = val.replace(/\D/g, '');
    return digits.length === 10 || (digits.length === 12 && digits.startsWith('91'));
  }, 'Enter a valid 10-digit Indian mobile number');

export const yearMonthSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM format (e.g., 2026-10)');

export const pastDueEntrySchema = z.object({
  periodMonth: yearMonthSchema,
  dueAmount: z.coerce.number().int().min(1, 'Past month due must be at least ₹1').max(500000),
  originalRentAmount: z.coerce.number().int().min(1).max(500000).optional(),
  note: z.string().trim().max(240).optional().default(''),
});

export const currentMonthBillingSchema = z.object({
  status: z.enum(['UNPAID', 'PARTIAL', 'PAID', 'START_NEXT_MONTH']),
  billingBasis: z.enum(['FULL_MONTH', 'PRO_RATA']).optional().default('FULL_MONTH'),
  dueAmount: z.coerce.number().int().min(0).max(500000).optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format').optional(),
});

export const verifyJoinCodeSchema = z.object({
  joinCode: z
    .string()
    .trim()
    .regex(/^\d{4}$/, 'Enter the 4-digit Hostel Join Code'),
});

export const publicSelfRegistrationSubmitSchema = z
  .object({
    joinCode: z
      .string()
      .trim()
      .regex(/^\d{4}$/, 'Enter the 4-digit Hostel Join Code'),
    name: z.string().trim().min(2, 'Full name is required').max(120),
    phone: indianPhoneSchema,
    email: z.string().trim().email('Enter a valid email address').optional().or(z.literal('')),
    collegeOrWorkplace: z
      .string()
      .trim()
      .min(2, 'College or workplace is required')
      .max(120),
    roomId: z.coerce.number().int().positive('Select your room'),
    joiningMonth: yearMonthSchema.optional().or(z.literal('')),
    password: z.string().optional().default(''),
    firebaseIdToken: z.string().trim().optional().default(''),
  })
  .superRefine((val, ctx) => {
    const hasPassword = Boolean(val.password && val.password.length > 0);
    const hasGoogle = Boolean(val.firebaseIdToken && val.firebaseIdToken.length > 0);
    if (!hasPassword && !hasGoogle) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Create a password or connect Google so you can log in once approved.',
        path: ['password'],
      });
    }
  });

export const publicJoinStatusCheckSchema = z
  .object({
    joinCode: z
      .string()
      .trim()
      .regex(/^\d{4}$/, 'Enter the 4-digit Hostel Join Code'),
    phone: optionalIndianPhoneSchema,
    firebaseIdToken: z.string().trim().optional().default(''),
  })
  .superRefine((val, ctx) => {
    const digits = (val.phone || '').replace(/\D/g, '');
    const hasPhone = digits.length >= 10;
    const hasGoogle = Boolean(val.firebaseIdToken && val.firebaseIdToken.length > 0);
    if (!hasPhone && !hasGoogle) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Enter your 10-digit mobile number or check with Google.',
        path: ['phone'],
      });
    }
  });

export const updateSelfRegistrationSettingsSchema = z.object({
  selfRegistrationEnabled: z.boolean().optional(),
  regenerateCode: z.boolean().optional().default(false),
});

export const approveRegistrationSchema = z.object({
  name: z.string().trim().min(2, 'Full name is required').max(120).optional(),
  phone: indianPhoneSchema.optional(),
  email: z.string().trim().email('Enter a valid email address').optional().or(z.literal('')).nullable(),
  collegeOrWorkplace: z.string().trim().max(120).optional(),
  roomId: z.coerce.number().int().positive().optional(),
  bedId: z.coerce.number().int().positive().optional(),
  monthlyRent: z.coerce.number().int().min(1000).max(200000),
  securityDeposit: z.coerce.number().int().min(0).max(500000).optional().default(0),
  joiningMonth: yearMonthSchema.optional(),
  joinDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format').optional(),
  currentMonthBilling: currentMonthBillingSchema.optional(),
  pastDues: z.array(pastDueEntrySchema).max(60).optional().default([]),
}).superRefine((val, ctx) => {
  if (
    val.currentMonthBilling?.status === 'PARTIAL' &&
    (!val.currentMonthBilling.dueAmount || val.currentMonthBilling.dueAmount < 1)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Enter unpaid balance due (> ₹0) for Partially Paid status.',
      path: ['currentMonthBilling', 'dueAmount'],
    });
  }
});

export const bulkApproveRegistrationsSchema = z.object({
  propertyId: z.coerce.number().int().positive(),
  defaultJoiningMonth: yearMonthSchema.optional(),
  defaultCurrentMonthStatus: z
    .enum(['START_NEXT_MONTH', 'PAID', 'UNPAID'])
    .default('START_NEXT_MONTH'),
  items: z
    .array(
      z.object({
        registrationId: z.coerce.number().int().positive(),
        name: z.string().trim().min(2).max(120).optional(),
        phone: indianPhoneSchema.optional(),
        email: z.string().trim().email().optional().or(z.literal('')).nullable(),
        collegeOrWorkplace: z.string().trim().max(120).optional(),
        roomId: z.coerce.number().int().positive().optional(),
        bedId: z.coerce.number().int().positive().optional(),
        monthlyRent: z.coerce.number().int().min(1000).max(200000).optional(),
        joiningMonth: yearMonthSchema.optional(),
        joinDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format').optional(),
        currentMonthBilling: currentMonthBillingSchema.optional(),
        pastDues: z.array(pastDueEntrySchema).max(60).optional(),
      })
    )
    .min(1)
    .max(100),
});

export const rejectRegistrationSchema = z.object({
  reason: z.string().trim().max(240).optional().default(''),
});

export const createTenantSchema = z
  .object({
    name: z.string().trim().min(2, 'Full name is required').max(120),
    phone: indianPhoneSchema,
    email: z.string().trim().email('Valid email required').optional().or(z.literal('')),
    propertyId: z.coerce.number().int().positive(),
    bedId: z.coerce.number().int().positive(),
    idType: z.enum(['Aadhaar', 'PAN', 'Passport', 'Driving License', 'College ID']).optional().default('Aadhaar'),
    idNumberMasked: z.string().trim().max(32).optional().default(''),
    idDocumentUrl: z.string().trim().optional().nullable(),
    occupation: z.string().trim().max(80).optional().default('Resident'),
    companyOrCollege: z.string().trim().max(120).optional().default(''),
    permanentAddress: z.string().trim().max(300).optional().default(''),
    emergencyContactName: z.string().trim().max(80).optional().default(''),
    emergencyContactPhone: optionalIndianPhoneSchema,
    joiningMonth: yearMonthSchema.optional(),
    joinDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format').optional(),
    monthlyRent: z.coerce.number().int().min(1000).max(200000),
    securityDeposit: z.coerce.number().int().min(0).max(500000),
    admissionType: z.enum(['NEW_JOINING', 'BOOK_MIGRATION']).optional().default('NEW_JOINING'),
    bookBillingOption: z.enum(['PAID_THIS_MONTH', 'DUE_THIS_MONTH', 'START_NEXT_MONTH']).optional(),
    pendingAmountThisMonth: z.coerce.number().int().min(0).max(500000).optional(),
    paidAmountThisMonth: z.coerce.number().int().min(0).max(500000).optional(),
    currentMonthBilling: currentMonthBillingSchema.optional(),
    pastDues: z.array(pastDueEntrySchema).max(60).optional().default([]),
    generateJoiningInvoice: z.boolean().default(true),
    sendWhatsappWelcome: z.boolean().default(true),
    enquiryId: z.coerce.number().int().positive().optional().nullable(),
    idempotencyKey: z.string().trim().min(8).max(120),
  })
  .superRefine((val, ctx) => {
    if (!val.joinDate && !val.joiningMonth) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Joining month or date is required.',
        path: ['joiningMonth'],
      });
    }
    const resolvedJoinMonth = val.joiningMonth ?? val.joinDate?.slice(0, 7) ?? '';
    if (val.idNumberMasked && val.idNumberMasked.trim().length > 0) {
      const check = validateMaskedIdNumber(val.idType, val.idNumberMasked);
      if (!check.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: check.message || 'Invalid ID format',
          path: ['idNumberMasked'],
        });
      }
    }
    if (val.currentMonthBilling) {
      if (
        val.currentMonthBilling.status === 'PARTIAL' &&
        (!val.currentMonthBilling.dueAmount || val.currentMonthBilling.dueAmount < 1)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Enter the remaining unpaid balance for the current month (at least ₹1).',
          path: ['currentMonthBilling', 'dueAmount'],
        });
      }
      if (
        val.currentMonthBilling.status === 'UNPAID' &&
        val.currentMonthBilling.dueAmount !== undefined &&
        val.currentMonthBilling.dueAmount < 1
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Current month unpaid due must be at least ₹1.',
          path: ['currentMonthBilling', 'dueAmount'],
        });
      }
    }
    const seenMonths = new Set<string>();
    val.pastDues.forEach((entry, idx) => {
      if (seenMonths.has(entry.periodMonth)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate past due month ${entry.periodMonth}.`,
          path: ['pastDues', idx, 'periodMonth'],
        });
      }
      seenMonths.add(entry.periodMonth);
      if (resolvedJoinMonth && entry.periodMonth < resolvedJoinMonth) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Past due month ${entry.periodMonth} cannot be before joining month ${resolvedJoinMonth}.`,
          path: ['pastDues', idx, 'periodMonth'],
        });
      }
    });
  });

const logbookDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format');

export const logbookSetupSchema = z.object({
  mode: z.enum(['IMPORT', 'ADOPT_EXISTING', 'START_EMPTY']).default('IMPORT'),
  tenants: z
    .array(
      z.object({
        key: z.string().trim().min(1).max(80),
        name: z.string().trim().min(2).max(120),
        phone: z.string().trim().max(40).optional().default(''),
        email: z.string().trim().max(254).optional().default(''),
        floorNumber: z.preprocess(
          (value) => (value === '' || value === undefined ? undefined : Number(value)),
          z.number().int().min(0).max(50).optional()
        ),
        roomNumber: z.string().trim().min(1).max(20),
        bedLabel: z.string().trim().min(1).max(40),
        joinDate: logbookDateSchema,
        monthlyRent: z.coerce.number().int().min(1000).max(200000),
        dueDate: z.string().trim().optional().default(''),
        openingBalance: z.coerce.number().int().min(0).max(1000000000),
      })
    )
    .max(1000),
  payments: z
    .array(
      z.object({
        tenantKey: z.string().trim().min(1).max(80),
        amount: z.coerce.number().int().min(1).max(1000000000),
        paidAt: logbookDateSchema,
        method: z.enum(['CASH', 'UPI', 'BANK', 'ONLINE', 'UNKNOWN']).optional().default('UNKNOWN'),
        reference: z.string().trim().max(120).optional().default(''),
      })
    )
    .max(10000)
    .default([]),
  confirmation: z.boolean().optional().default(false),
}).superRefine((data, ctx) => {
  if (data.mode === 'IMPORT' && data.tenants.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Add at least one resident to import.',
      path: ['tenants'],
    });
  }
  if (data.mode === 'ADOPT_EXISTING' && (data.tenants.length > 0 || data.payments.length > 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Existing records cannot be imported again during adoption.',
      path: ['mode'],
    });
  }
  if (data.mode === 'START_EMPTY' && (data.tenants.length > 0 || data.payments.length > 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Cannot pass resident or payment rows when starting an empty hostel.',
      path: ['mode'],
    });
  }
});

export const updateTenantProfileSchema = z
  .object({
    name: z.string().trim().min(2, 'Full name is required').max(120),
    phone: indianPhoneSchema.optional(),
    email: z.string().trim().email('Enter a valid email address').optional().or(z.literal('')),
    photoUrl: z.string().trim().max(500).optional().nullable(),
    dateOfBirth: z
      .string()
      .trim()
      .refine((v) => v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Use YYYY-MM-DD format')
      .optional()
      .nullable(),
    occupation: z.string().trim().max(80).optional().default(''),
    companyOrCollege: z.string().trim().max(120).optional().default(''),
    permanentAddress: z.string().trim().max(300).optional().default(''),
    emergencyContactName: z.string().trim().max(80).optional().default(''),
    emergencyContactRelation: z.string().trim().max(60).optional().default(''),
    emergencyContactPhone: optionalIndianPhoneSchema,
    monthlyRent: z.coerce.number().int().min(1000, 'Minimum monthly rent is ₹1,000').max(200000).optional(),
    securityDeposit: z.coerce.number().int().min(0, 'Security deposit cannot be negative').max(500000).optional(),
    idType: z.enum(['Aadhaar', 'PAN', 'Passport', 'Driving License', 'College ID']).optional().default('Aadhaar'),
    idNumberMasked: z.string().trim().max(32).optional().default(''),
    idDocumentUrl: z.string().trim().optional().nullable(),
  })
  .superRefine((val, ctx) => {
    if (val.idNumberMasked && val.idNumberMasked.trim().length > 0) {
      const check = validateMaskedIdNumber(val.idType, val.idNumberMasked);
      if (!check.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: check.message || 'Invalid ID format',
          path: ['idNumberMasked'],
        });
      }
    }
  });

export const moveOutTenantSchema = z.object({
  leaveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  depositDeductions: z.coerce.number().int().min(0).max(500000).default(0),
  depositStatus: z.enum(['HELD', 'PARTIAL_REFUND', 'REFUNDED', 'FORFEITED']),
  depositSettlementNote: z.string().trim().max(400).default(''),
});

export const transferTenantSchema = z.object({
  targetBedId: z.coerce.number().int().positive(),
  monthlyRent: z.coerce.number().int().min(0).max(500000).optional(),
});

export const swapTenantBedsSchema = z
  .object({
    tenantAId: z.coerce.number().int().positive(),
    tenantBId: z.coerce.number().int().positive(),
    updateRentToTargetRoom: z.boolean().default(false),
  })
  .refine((d) => d.tenantAId !== d.tenantBId, {
    message: 'Select two different residents to swap beds.',
  });

export const rearrangeRoomBedsSchema = z.object({
  assignments: z
    .array(
      z.object({
        bedId: z.coerce.number().int().positive(),
        tenantId: z.coerce.number().int().positive().nullable(),
      })
    )
    .min(1)
    .max(24),
});

export const generateInvoicesSchema = z.object({
  month: z.coerce.number().int().min(1).max(12),
  year: z.coerce.number().int().min(2024).max(2035),
  propertyId: z.coerce.number().int().positive().optional(),
  applyLateFees: z.boolean().default(true),
  confirmPastPeriod: z.boolean().default(false),
});

export const recordPaymentSchema = z.object({
  invoiceId: z.coerce.number().int().positive(),
  amount: z.coerce.number().int().min(1).max(1000000),
  method: z.enum(['CASH', 'UPI', 'BANK', 'ONLINE']),
  reference: z.string().trim().max(120).default(''),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  screenshotUrl: z.string().trim().max(255).optional().nullable(),
  notes: z.string().trim().max(240).optional(),
  idempotencyKey: z.string().trim().min(8).max(120),
  sendWhatsappReceipt: z.boolean().default(true),
});

export const recordTenantFifoPaymentSchema = z.object({
  invoiceId: z.coerce.number().int().positive().optional(),
  amount: z.coerce.number().int().min(1).max(1000000),
  method: z.enum(['CASH', 'UPI', 'BANK', 'ONLINE']),
  reference: z.string().trim().max(120).default(''),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  screenshotUrl: z.string().trim().max(255).optional().nullable(),
  notes: z.string().trim().max(240).optional(),
  idempotencyKey: z.string().trim().min(8).max(120),
  sendWhatsappReceipt: z.boolean().default(true),
});

export const reviewPaymentSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().max(240).optional(),
  notes: z.string().trim().max(240).optional(),
});

export const deskSignoffPaymentSchema = z.object({
  signatureFileUrl: z.string().trim().max(255).optional().nullable(),
  confirmedByName: z.string().trim().min(1, 'Student name is required').max(120),
});

export const studentDisputePaymentSchema = z.object({
  reason: z.string().trim().min(5, 'Please describe the mismatch (at least 5 characters)').max(240),
});

export const publicReceiptConfirmActionSchema = z
  .object({
    action: z.enum(['CONFIRM', 'DISPUTE']),
    reason: z.string().trim().max(240).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.action === 'DISPUTE' && (!val.reason || val.reason.trim().length < 5)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Please explain the mismatch (at least 5 characters).',
        path: ['reason'],
      });
    }
  });

export const resolveDisputePaymentSchema = z.object({
  resolutionNote: z.string().trim().min(3, 'Enter a short resolution note').max(240),
});

export const createPastDueArrearSchema = z.object({
  periodMonth: yearMonthSchema,
  dueAmount: z.coerce.number().int().min(1, 'Due amount must be at least ₹1').max(500000),
  originalRentAmount: z.coerce.number().int().min(1).max(500000).optional(),
  note: z.string().trim().max(240).optional().default(''),
});

export const updatePastDueArrearSchema = z.object({
  dueAmount: z.coerce.number().int().min(1, 'Due amount must be at least ₹1').max(500000),
  originalRentAmount: z.coerce.number().int().min(1).max(500000).optional(),
  note: z.string().trim().max(240).optional(),
});

export const reversePaymentSchema = z.object({
  reason: z.string().trim().min(5).max(240),
  idempotencyKey: z.string().trim().min(8).max(120),
});

export const tenantUpiSubmissionSchema = z.object({
  invoiceId: z.coerce.number().int().positive(),
  amount: z.coerce.number().int().min(1).max(1000000),
  reference: z
    .string()
    .trim()
    .min(6, 'Enter valid UTR / UPI transaction reference')
    .max(120)
    .superRefine((val, ctx) => {
      const check = validateUpiTransactionReference(val);
      if (!check.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: check.error || 'Enter a valid UTR / UPI transaction reference.',
        });
      }
    }),
  screenshotUrl: z.string().trim().optional().nullable(),
  ocrExtractedAmount: z.coerce.number().int().min(1).max(500000).nullable().optional(),
  ocrConfidence: z.enum(['HIGH', 'MEDIUM', 'LOW', 'NONE']).nullable().optional(),
  notes: z.string().trim().max(240).optional(),
  idempotencyKey: z.string().trim().min(8).max(120),
});

export const createComplaintSchema = z.object({
  title: z.string().trim().min(3, 'Short title is required').max(140),
  category: z.enum(['PLUMBING', 'ELECTRICAL', 'WIFI', 'HOUSEKEEPING', 'FOOD', 'SECURITY', 'OTHER']),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).default('MEDIUM'),
  description: z.string().trim().min(5, 'Describe the issue').max(1200),
  photoUrl: z.string().trim().optional().nullable(),
  tenantId: z.coerce.number().int().positive().optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
  confirmDuplicate: z.boolean().optional(),
});

export const updateComplaintSchema = z.object({
  status: z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED']).optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
  assignedToUserId: z.coerce.number().int().positive().nullable().optional(),
});

export const createNoticeSchema = z.object({
  title: z.string().trim().min(3).max(140),
  body: z.string().trim().min(5).max(2000),
  propertyId: z.coerce.number().int().positive().nullable().optional(),
  pinned: z.boolean().default(false),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const createExpenseSchema = z.object({
  propertyId: z.coerce.number().int().positive(),
  category: z.enum([
    'ELECTRICITY',
    'WATER',
    'MAINTENANCE',
    'STAFF_SALARY',
    'FOOD_KITCHEN',
    'INTERNET',
    'HOUSEKEEPING',
    'OTHER',
  ]),
  amount: z.coerce.number().int().min(1).max(5000000),
  expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  vendor: z.string().trim().max(120).default(''),
  note: z.string().trim().max(300).default(''),
  reference: z.string().trim().max(120).optional().default(''),
});

export const createExpenseRequestSchema = createExpenseSchema.extend({
  idempotencyKey: z.string().uuid(),
  confirmDuplicate: z.boolean().optional(),
});

export const expenseAdjustmentSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('CORRECTION'),
    targetAmount: z.coerce.number().int().min(1).max(5000000),
    reason: z.string().trim().min(3).max(300),
    idempotencyKey: z.string().uuid(),
  }),
  z.object({
    type: z.literal('REVERSAL'),
    reason: z.string().trim().min(3).max(300),
    idempotencyKey: z.string().uuid(),
  }),
]);

export const publicEnquirySchema = z.object({
  propertyId: z.coerce.number().int().positive(),
  name: z.string().trim().min(2, 'Your name is required').max(100),
  phone: indianPhoneSchema,
  email: z.string().trim().email('Invalid email').optional().or(z.literal('')),
  preferredRoomType: z.enum(['SINGLE', 'DOUBLE', 'TRIPLE', 'DORM']).default('DOUBLE'),
  moveInDate: z.string().trim().max(32).optional(),
  message: z.string().trim().max(600).default(''),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
  website: z.string().max(0).optional(), // Honeypot spam trap
});

export const updateEnquirySchema = z.object({
  status: z.enum(['NEW_ENQUIRY', 'CONTACTED', 'APPROVED', 'REJECTED', 'CONVERTED_TO_STUDENT']),
  notes: z.string().trim().max(600).default(''),
});

export const organizationPaymentMethodSchema = z
  .object({
    id: z.string().trim().min(1).max(48).regex(/^[a-zA-Z0-9_-]+$/),
    label: z.string().trim().min(2, 'Saved name must be at least 2 characters').max(60),
    kind: z.enum(['UPI', 'BANK', 'QR']),
    upiId: z.string().trim().max(80).optional().default(''),
    payeeName: z.string().trim().max(100).optional().default(''),
    bankName: z.string().trim().max(100).optional().default(''),
    accountNumber: z.string().trim().max(40).optional().default(''),
    ifsc: z.string().trim().toUpperCase().max(11).optional().default(''),
    qrImageUrl: z.string().trim().max(255).optional().default(''),
    isDefault: z.boolean().default(false),
    isActive: z.boolean().default(true),
  })
  .superRefine((val, ctx) => {
    if (val.upiId && !isValidUpiVpa(val.upiId)) {
      ctx.addIssue({ code: 'custom', path: ['upiId'], message: 'Enter a valid UPI ID (e.g., hostel@okaxis).' });
    }
    if (val.kind === 'UPI' && !val.upiId) {
      ctx.addIssue({ code: 'custom', path: ['upiId'], message: 'UPI ID is required for UPI accounts.' });
    }
    if (val.kind === 'BANK' && !val.bankName && !val.accountNumber && !val.upiId) {
      ctx.addIssue({ code: 'custom', path: ['bankName'], message: 'Enter bank name / account details or UPI ID.' });
    }
    if (val.ifsc && !IFSC_CODE_REGEX.test(val.ifsc)) {
      ctx.addIssue({ code: 'custom', path: ['ifsc'], message: 'Enter a valid 11-character IFSC code (e.g., HDFC0001234).' });
    }
    if (val.kind === 'QR' && !val.qrImageUrl && !val.upiId) {
      ctx.addIssue({ code: 'custom', path: ['qrImageUrl'], message: 'Upload a QR image or enter a UPI ID.' });
    }
    if (val.qrImageUrl && !isUploadedQrReference(val.qrImageUrl)) {
      ctx.addIssue({ code: 'custom', path: ['qrImageUrl'], message: 'QR image must be a verified uploaded file reference.' });
    }
  });

export const whatsappAutomationTriggersSchema = z.object({
  rentReminder: z.boolean(),
  paymentReceipt: z.boolean(),
  overdueReminder: z.boolean(),
  proofRejectedOrReversed: z.boolean(),
  tenantInvite: z.boolean(),
});

export const updateWhatsAppAutomationSchema = z.object({
  whatsappAutomationEnabled: z.boolean().optional(),
  whatsappAutomationTriggers: whatsappAutomationTriggersSchema.partial().optional(),
});

export const updateSettingsSchema = z.object({
  name: z.string().trim().min(2).max(120),
  brandColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  upiId: z.string().trim().min(3).max(80),
  upiPayeeName: z.string().trim().min(2).max(100),
  paymentMethods: z.array(organizationPaymentMethodSchema).max(MAX_ORGANIZATION_PAYMENT_METHODS).optional(),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .refine(
      (val) => val === '' || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(val),
      'Enter a valid 15-character Indian GSTIN or leave blank'
    )
    .default(''),
  gstRatePct: z.coerce.number().int().min(0).max(28).default(0),
  billingDayDefault: z.coerce.number().int().min(1).max(28),
  dueDaysAfterInvoice: z.coerce.number().int().min(1).max(25),
  lateFeePerDay: z.coerce.number().int().min(0).max(2000),
  graceDays: z.coerce.number().int().min(0).max(15),
  noticePeriodDays: z.coerce.number().int().min(7).max(90),
  phone: indianPhoneSchema,
  email: z.string().trim().email(),
  address: z
    .string()
    .trim()
    .max(250, 'Hostel address must be at most 250 characters')
    .refine(
      (val) => val === '' || val.length >= 3,
      'Enter at least 3 characters for hostel address or leave blank'
    )
    .default(''),
  bankDetails: z.string().trim().max(400).optional().default(''),
  paymentInstructions: z.string().trim().max(500).optional().default(''),
  defaultTenantInviteChannel: z.enum(['WHATSAPP', 'EMAIL', 'BOTH']).optional(),
  whatsappAutomationEnabled: z.boolean().optional(),
  whatsappAutomationTriggers: whatsappAutomationTriggersSchema.partial().optional(),
});

export const inviteStaffSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email(),
  phone: indianPhoneSchema.optional(),
  assignedPropertyIds: z.array(z.coerce.number().int().positive()).default([]),
}).strict();

export const invitationAcceptSchema = z.object({
  token: z.string().trim().min(32).max(128),
  password: newPasswordZodField('Password'),
  email: z.string().trim().email('Enter a valid email address').optional().or(z.literal('')),
}).strict();

export const invitationAcceptGoogleSchema = z.object({
  token: z.string().trim().min(32).max(128),
  firebaseIdToken: z.string().trim().min(20).max(8192),
}).strict();

export const linkGoogleAccountSchema = z.object({
  firebaseIdToken: z.string().trim().min(20).max(8192),
}).strict();

export const platformOrganizationInvitationSchema = z.object({
  organizationName: z.string().trim().min(2).max(120),
  ownerName: z.string().trim().min(2).max(100),
  ownerEmail: z.string().trim().email(),
  ownerPhone: indianPhoneSchema.optional(),
  pilotEntitlement: z.boolean().default(false),
}).strict();

export const platformOwnerInvitationSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email(),
  phone: indianPhoneSchema.optional(),
}).strict();

export const requestOtpSchema = z.object({
  email: z.string().trim().email('Valid email is required'),
});

export const verifyOtpSchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  otp: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit verification code'),
});

export const forgotPasswordSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(3, 'Enter your registered email or mobile number')
    .max(254, 'Email or mobile number is too long'),
});

export const resetPasswordSchema = z
  .object({
    identifier: z
      .string()
      .trim()
      .min(3, 'Email or mobile number is required')
      .max(254, 'Email or mobile number is too long'),
    code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit reset code'),
    newPassword: newPasswordZodField('New password'),
  })
  .superRefine((val, ctx) => {
    const check = validateNewPassword(val.newPassword, { identifier: val.identifier }, 'New password');
    if (!check.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: check.message || 'New password does not meet security requirements',
        path: ['newPassword'],
      });
    }
  });

export const studentMoveOutRequestSchema = z.object({
  requestedLeaveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Select a valid expected leaving date'),
  reason: z.string().trim().min(2, 'Please provide a reason for leaving').max(200),
  notes: z.string().trim().max(500).optional().default(''),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const ownerMoveOutReviewSchema = z.object({
  status: z.enum(['UNDER_REVIEW', 'REJECTED']),
  ownerNote: z.string().trim().max(400).optional().default(''),
});

export const updateAccountProfileSchema = z.object({
  name: z.string().trim().min(2, 'Full name is required').max(120),
  photoUrl: z.string().trim().max(500).optional().nullable(),
});

export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, 'Current password is required')
      .max(PASSWORD_VERIFY_MAX_LENGTH, 'Current password is too long'),
    newPassword: newPasswordZodField('New password'),
    confirmNewPassword: z
      .string()
      .min(PASSWORD_MIN_LENGTH, `Please confirm your new password (at least ${PASSWORD_MIN_LENGTH} characters)`)
      .max(PASSWORD_MAX_LENGTH),
  })
  .refine((val) => val.newPassword === val.confirmNewPassword, {
    message: 'New password and confirmation do not match',
    path: ['confirmNewPassword'],
  })
  .refine((val) => val.newPassword !== val.currentPassword, {
    message: 'New password must be different from your current password',
    path: ['newPassword'],
  });

export const setOrResetPasswordSchema = z
  .object({
    currentPassword: z.string().max(PASSWORD_VERIFY_MAX_LENGTH, 'Current password is too long').optional().default(''),
    newPassword: newPasswordZodField('New password'),
    confirmNewPassword: z
      .string()
      .min(PASSWORD_MIN_LENGTH, `Please confirm your new password (at least ${PASSWORD_MIN_LENGTH} characters)`)
      .max(PASSWORD_MAX_LENGTH),
  })
  .refine((val) => val.newPassword === val.confirmNewPassword, {
    message: 'New password and confirmation do not match',
    path: ['confirmNewPassword'],
  });

export const requestEmailChangeSchema = z.object({
  currentPassword: z.string().max(PASSWORD_VERIFY_MAX_LENGTH, 'Current password is too long').optional().default(''),
  newEmail: z.string().trim().email('Enter a valid new email address').max(254),
});

export const confirmCodeSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit verification code'),
});

export const requestPhoneChangeSchema = z.object({
  currentPassword: z.string().max(PASSWORD_VERIFY_MAX_LENGTH, 'Current password is too long').optional().default(''),
  newPhone: indianPhoneSchema,
});

export const updateNotificationPrefsSchema = z.object({
  hostelNotices: z.boolean().default(true),
  rentReminders: z.boolean().default(true),
  complaintUpdates: z.boolean().default(true),
});

export const updateRentReminderConsentSchema = z.object({
  email: z.boolean(),
  whatsapp: z.boolean(),
});

export const adminResetPasswordSchema = z.object({
  newPassword: newPasswordZodField('New password'),
});

const adminDirectoryHostelBaseShape = {
  name: z.string().trim().min(2, 'Hostel name is required').max(120),
  locality: z.string().trim().min(2, 'Area or locality is required').max(100),
  city: z.string().trim().min(2, 'City is required').max(80),
  address: z.string().trim().max(240),
  genderType: z.enum(['BOYS', 'GIRLS', 'COED']),
  nearbyLandmarks: z.array(z.string().trim().min(1).max(80)).max(12),
  amenities: z.array(z.string().trim().min(1).max(60)).max(20),
  description: z.string().trim().max(1200),
  indicativeRentMin: z.number().int().min(0).max(200000),
  indicativeRentMax: z.number().int().min(0).max(200000),
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
  photos: z.array(z.string().trim().min(1).max(500)).max(8),
  videos: z.array(z.string().trim().min(1).max(500)).max(4),
  isPublic: z.boolean(),
};

export const adminCreateDirectoryHostelSchema = z.object({
  name: adminDirectoryHostelBaseShape.name,
  locality: adminDirectoryHostelBaseShape.locality,
  city: adminDirectoryHostelBaseShape.city,
  address: adminDirectoryHostelBaseShape.address.optional().default(''),
  genderType: adminDirectoryHostelBaseShape.genderType.default('BOYS'),
  nearbyLandmarks: adminDirectoryHostelBaseShape.nearbyLandmarks.optional().default([]),
  amenities: adminDirectoryHostelBaseShape.amenities.optional().default([]),
  description: adminDirectoryHostelBaseShape.description.optional().default(''),
  indicativeRentMin: adminDirectoryHostelBaseShape.indicativeRentMin.optional().default(0),
  indicativeRentMax: adminDirectoryHostelBaseShape.indicativeRentMax.optional().default(0),
  latitude: adminDirectoryHostelBaseShape.latitude.optional(),
  longitude: adminDirectoryHostelBaseShape.longitude.optional(),
  photos: adminDirectoryHostelBaseShape.photos.optional().default([]),
  videos: adminDirectoryHostelBaseShape.videos.optional().default([]),
  isPublic: adminDirectoryHostelBaseShape.isPublic.optional().default(false),
});

export const adminUpdateDirectoryHostelSchema = z.object(adminDirectoryHostelBaseShape).partial();

export const adminSendDirectoryActivationSchema = z.object({
  ownerName: z.string().trim().min(2, 'Owner name is required').max(100),
  ownerEmail: z.string().trim().email('Valid owner email is required').max(254),
  ownerPhone: z.string().trim().max(20).optional().default(''),
  accountTier: z.enum(['LISTING_ONLY', 'LISTING_AND_SOFTWARE']).default('LISTING_ONLY'),
  claimId: z.number().int().positive().optional(),
});

export const publicHostelClaimRequestSchema = z.object({
  claimantName: z.string().trim().min(2, 'Your name is required').max(100),
  claimantEmail: z.string().trim().email('Valid email is required').max(254),
  claimantPhone: indianPhoneSchema,
  requestedAccountTier: z.enum(['LISTING_ONLY', 'LISTING_AND_SOFTWARE']).default('LISTING_ONLY'),
  verificationNote: z.string().trim().max(600).optional().default(''),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
  website: z.string().max(120).optional().default(''),
});

export const requestDeleteAccountOtpSchema = z.object({
  currentPassword: z.string().max(128).optional().default(''),
});

export const confirmDeleteAccountOtpSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit verification code'),
  confirmPhrase: z
    .string()
    .trim()
    .refine((v) => v.toUpperCase() === 'DELETE', 'Type DELETE to confirm permanent account deletion'),
});

export const createDailyLogbookEntrySchema = z.object({
  propertyId: z.coerce.number().int().positive(),
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid entry date (YYYY-MM-DD)'),
  shift: z.enum(['MORNING', 'EVENING', 'NIGHT', 'GENERAL']).default('GENERAL'),
  category: z.enum(['CHECK_IN', 'CHECK_OUT', 'VISITOR', 'MAINTENANCE', 'HANDOVER', 'INCIDENT', 'NOTE']).default('NOTE'),
  summary: z.string().trim().min(3, 'Enter a concise summary (min 3 characters)').max(180),
  details: z.string().trim().max(1500).optional().default(''),
  tenantId: z.coerce.number().int().positive().nullable().optional(),
  correctsEntryId: z.coerce.number().int().positive().nullable().optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const voidDailyLogbookEntrySchema = z.object({
  reason: z.string().trim().min(3, 'Enter a reason (min 3 characters) to void this log entry').max(300),
});



