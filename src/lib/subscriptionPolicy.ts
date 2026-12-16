export type SubscriptionStatus =
  | 'TRIALING'
  | 'PILOT'
  | 'ACTIVE'
  | 'PAST_DUE'
  | 'SUSPENDED'
  | 'EXPIRED'
  | 'CANCELLED';

export const SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = [
  'PILOT',
  'TRIALING',
  'ACTIVE',
  'PAST_DUE',
  'SUSPENDED',
  'EXPIRED',
  'CANCELLED',
] as const;

export const ALLOWED_SUBSCRIPTION_TRANSITIONS: Readonly<
  Record<SubscriptionStatus, readonly SubscriptionStatus[]>
> = Object.freeze({
  PILOT: Object.freeze(['TRIALING', 'ACTIVE', 'SUSPENDED', 'EXPIRED', 'CANCELLED'] as const),
  TRIALING: Object.freeze(['ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED'] as const),
  ACTIVE: Object.freeze(['ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED'] as const),
  PAST_DUE: Object.freeze(['ACTIVE', 'SUSPENDED', 'EXPIRED', 'CANCELLED'] as const),
  SUSPENDED: Object.freeze(['ACTIVE', 'TRIALING', 'EXPIRED', 'CANCELLED'] as const),
  EXPIRED: Object.freeze(['ACTIVE', 'TRIALING', 'CANCELLED'] as const),
  CANCELLED: Object.freeze(['ACTIVE'] as const),
});

export class InvalidSubscriptionTransitionError extends Error {
  readonly statusCode = 409;
  readonly code = 'INVALID_SUBSCRIPTION_TRANSITION';
  readonly fromStatus: SubscriptionStatus;
  readonly toStatus: SubscriptionStatus;

  constructor(fromStatus: SubscriptionStatus, toStatus: SubscriptionStatus, message?: string) {
    super(
      message ??
        `Cannot transition subscription status from ${fromStatus} to ${toStatus}.`
    );
    this.name = 'InvalidSubscriptionTransitionError';
    this.fromStatus = fromStatus;
    this.toStatus = toStatus;
  }
}

export function isKnownSubscriptionStatus(status: string): status is SubscriptionStatus {
  return SUBSCRIPTION_STATUSES.includes(status as SubscriptionStatus);
}

export function canTransitionSubscriptionStatus(
  fromStatus: SubscriptionStatus,
  toStatus: SubscriptionStatus
): boolean {
  const allowed = ALLOWED_SUBSCRIPTION_TRANSITIONS[fromStatus];
  return Array.isArray(allowed) && allowed.includes(toStatus);
}

export function assertSubscriptionTransition(
  fromStatus: SubscriptionStatus,
  toStatus: SubscriptionStatus
): void {
  if (!isKnownSubscriptionStatus(fromStatus)) {
    throw new RangeError(`Unknown source subscription status: ${String(fromStatus)}`);
  }
  if (!isKnownSubscriptionStatus(toStatus)) {
    throw new RangeError(`Unknown target subscription status: ${String(toStatus)}`);
  }
  if (!canTransitionSubscriptionStatus(fromStatus, toStatus)) {
    throw new InvalidSubscriptionTransitionError(fromStatus, toStatus);
  }
}

export interface SubscriptionSnapshot {
  subscriptionStatus: string;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  pilotEntitlement: boolean;
  graceEndsAt?: Date | null;
}

export function addOneCalendarMonth(date: Date): Date {
  const result = new Date(date);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

export function addCalendarMonths(date: Date, months: number): Date {
  const wholeMonths = Math.max(1, Math.floor(months));
  let cursor = new Date(date);
  for (let i = 0; i < wholeMonths; i += 1) {
    cursor = addOneCalendarMonth(cursor);
  }
  return cursor;
}

export interface PilotStatusSnapshot {
  subscriptionStatus?: string | null;
  pilotEntitlement?: boolean | null;
  commercialClassification?: string | null;
}

/**
 * Explicit pilot free-access check. Only organizations explicitly holding
 * `PILOT` subscription status + `pilotEntitlement: true` (excluding commercial
 * `CUSTOMER`, `TEST`, `INTERNAL`, and `UNCLASSIFIED` records) qualify.
 */
export function isPilotOrganization(org: PilotStatusSnapshot | null | undefined): boolean {
  if (!org) return false;
  if (org.subscriptionStatus !== 'PILOT' || org.pilotEntitlement !== true) {
    return false;
  }
  const classification = org.commercialClassification;
  if (
    classification === 'CUSTOMER' ||
    classification === 'TEST' ||
    classification === 'INTERNAL' ||
    classification === 'UNCLASSIFIED'
  ) {
    return false;
  }
  return true;
}

export function resolveSubscriptionAccess(
  subscription: SubscriptionSnapshot,
  now: Date = new Date()
): { status: SubscriptionStatus; accessAllowed: boolean; trialEndsAt: Date | null; graceEndsAt?: Date | null } {
  const baseStatus = isKnownSubscriptionStatus(subscription.subscriptionStatus)
    ? subscription.subscriptionStatus
    : 'EXPIRED';
  const expiredTrial =
    baseStatus === 'TRIALING' &&
    (!subscription.trialEndsAt || subscription.trialEndsAt.getTime() <= now.getTime());
  const status = expiredTrial ? 'EXPIRED' : baseStatus;
  const inGracePeriod =
    status === 'PAST_DUE' &&
    Boolean(subscription.graceEndsAt && subscription.graceEndsAt.getTime() > now.getTime());

  const accessAllowed =
    status === 'ACTIVE' ||
    (status === 'PILOT' && subscription.pilotEntitlement) ||
    (status === 'TRIALING' && subscription.trialEndsAt !== null) ||
    inGracePeriod;

  return {
    status,
    accessAllowed,
    trialEndsAt: subscription.trialEndsAt,
    ...(subscription.graceEndsAt !== undefined ? { graceEndsAt: subscription.graceEndsAt } : {}),
  };
}
