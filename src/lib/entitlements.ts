export const SUBSCRIPTIONS_ENABLED = false;

export function isSubscriptionsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (SUBSCRIPTIONS_ENABLED) return true;
  return env.SUBSCRIPTIONS_ENABLED?.trim().toLowerCase() === 'true';
}

export type PlanTier = 'FREE' | 'STARTER' | 'GROWTH' | 'ENTERPRISE';

export type FeatureKey =
  | 'hostels'
  | 'beds'
  | 'students'
  | 'rent_records'
  | 'complaints'
  | 'notices'
  | 'public_listing'
  | 'logbook'
  | 'reports'
  | 'file_uploads'
  | 'notifications_whatsapp';

export interface PlanEntitlement {
  label: string;
  maxProperties: number | null;
  maxRooms: number | null;
  maxBeds: number | null;
  maxManagers: number | null;
  maxTenants: number | null;
  maxStorageBytes: number | null;
  monthlyFreeEmailsPerBed: number;
  priceInr: number;
  features: Record<FeatureKey, boolean>;
}

const ALL_FEATURES_ENABLED: Record<FeatureKey, boolean> = {
  hostels: true,
  beds: true,
  students: true,
  rent_records: true,
  complaints: true,
  notices: true,
  public_listing: true,
  logbook: true,
  reports: true,
  file_uploads: true,
  notifications_whatsapp: true,
};

const STARTER_FEATURES: Record<FeatureKey, boolean> = {
  ...ALL_FEATURES_ENABLED,
  notifications_whatsapp: false,
};

export const FUTURE_PLAN_ENTITLEMENTS: Record<PlanTier, PlanEntitlement> = {
  FREE: {
    label: 'Free Access',
    maxProperties: null,
    maxRooms: null,
    maxBeds: null,
    maxManagers: null,
    maxTenants: null,
    maxStorageBytes: null,
    monthlyFreeEmailsPerBed: 10,
    priceInr: 0,
    features: { ...ALL_FEATURES_ENABLED },
  },
  STARTER: {
    label: 'Starter PG',
    maxProperties: 1,
    maxRooms: 15,
    maxBeds: 35,
    maxManagers: 1,
    maxTenants: 35,
    maxStorageBytes: 50 * 1024 * 1024,
    monthlyFreeEmailsPerBed: 10,
    priceInr: 999,
    features: { ...STARTER_FEATURES },
  },
  GROWTH: {
    label: 'Growth Operator',
    maxProperties: 5,
    maxRooms: 80,
    maxBeds: 200,
    maxManagers: 5,
    maxTenants: 200,
    maxStorageBytes: 500 * 1024 * 1024,
    monthlyFreeEmailsPerBed: 10,
    priceInr: 2499,
    features: { ...ALL_FEATURES_ENABLED },
  },
  ENTERPRISE: {
    label: 'Enterprise Co-Living',
    maxProperties: null,
    maxRooms: null,
    maxBeds: null,
    maxManagers: null,
    maxTenants: null,
    maxStorageBytes: null,
    monthlyFreeEmailsPerBed: 10,
    priceInr: 5999,
    features: { ...ALL_FEATURES_ENABLED },
  },
};

function mergeEntitlementOverride(
  base: PlanEntitlement,
  override: Partial<PlanEntitlement> | undefined
): PlanEntitlement {
  if (!override || typeof override !== 'object') {
    return base;
  }
  const features: Record<FeatureKey, boolean> = { ...base.features };
  if (override.features && typeof override.features === 'object') {
    for (const key of Object.keys(base.features) as FeatureKey[]) {
      if (typeof override.features[key] === 'boolean') {
        features[key] = override.features[key];
      }
    }
  }
  return {
    label: typeof override.label === 'string' && override.label.trim() ? override.label.trim() : base.label,
    maxProperties:
      override.maxProperties === null || (typeof override.maxProperties === 'number' && override.maxProperties >= 0)
        ? override.maxProperties
        : base.maxProperties,
    maxRooms:
      override.maxRooms === null || (typeof override.maxRooms === 'number' && override.maxRooms >= 0)
        ? override.maxRooms
        : base.maxRooms,
    maxBeds:
      override.maxBeds === null || (typeof override.maxBeds === 'number' && override.maxBeds >= 0)
        ? override.maxBeds
        : base.maxBeds,
    maxManagers:
      override.maxManagers === null || (typeof override.maxManagers === 'number' && override.maxManagers >= 0)
        ? override.maxManagers
        : base.maxManagers,
    maxTenants:
      override.maxTenants === null || (typeof override.maxTenants === 'number' && override.maxTenants >= 0)
        ? override.maxTenants
        : base.maxTenants,
    maxStorageBytes:
      override.maxStorageBytes === null ||
      (typeof override.maxStorageBytes === 'number' && override.maxStorageBytes >= 0)
        ? override.maxStorageBytes
        : base.maxStorageBytes,
    monthlyFreeEmailsPerBed:
      typeof override.monthlyFreeEmailsPerBed === 'number' && override.monthlyFreeEmailsPerBed >= 0
        ? override.monthlyFreeEmailsPerBed
        : base.monthlyFreeEmailsPerBed,
    priceInr:
      typeof override.priceInr === 'number' && override.priceInr >= 0
        ? override.priceInr
        : base.priceInr,
    features,
  };
}

export function getActiveEntitlement(
  planTier: string | null | undefined,
  subscriptionsEnabled: boolean = isSubscriptionsEnabled(),
  customEntitlements?: Partial<Record<PlanTier, Partial<PlanEntitlement>>> | Record<string, unknown> | null
): PlanEntitlement {
  if (!subscriptionsEnabled) {
    return FUTURE_PLAN_ENTITLEMENTS.FREE;
  }
  const normalized = planTier?.trim().toUpperCase();
  const key: PlanTier =
    normalized && normalized in FUTURE_PLAN_ENTITLEMENTS
      ? (normalized as PlanTier)
      : 'STARTER';
  const base = FUTURE_PLAN_ENTITLEMENTS[key] || FUTURE_PLAN_ENTITLEMENTS.STARTER;
  const override = customEntitlements
    ? (customEntitlements[key] as Partial<PlanEntitlement> | undefined)
    : undefined;
  return mergeEntitlementOverride(base, override);
}

export function isFeatureAvailable(
  feature: FeatureKey,
  planTier: string | null | undefined,
  subscriptionsEnabled: boolean = isSubscriptionsEnabled(),
  customEntitlements?: Partial<Record<PlanTier, Partial<PlanEntitlement>>> | Record<string, unknown> | null
): boolean {
  const entitlement = getActiveEntitlement(planTier, subscriptionsEnabled, customEntitlements);
  return Boolean(entitlement.features[feature]);
}
