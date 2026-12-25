import { createHmac } from 'node:crypto';
import { and, desc, eq, gt, inArray, or } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import {
  sanitizeSubFeatureRatings,
  type SubFeatureRatings,
} from '../lib/ratingPolicy.ts';

export const PROPERTY_REVIEW_META_ENTITY_TYPE = 'PROPERTY_REVIEW_META';
export const PROPERTY_REVIEW_META_ACTION = 'PROPERTY_REVIEW_SCALES_RECORDED';

type DbExecutor = Pick<typeof db, 'select' | 'insert'>;

export interface StoredPropertyReviewMeta {
  propertyId: number;
  subRatings: SubFeatureRatings;
  exactOverall: number;
  trustWeight: number;
  ipHash: string;
  deviceHash: string;
  anomalyReason: string;
}

export interface ReviewAntiSpamSignals {
  recentLowUnverifiedIn6h: number;
  recentTotalUnverifiedIn2h: number;
  sameDeviceRecentCount24h: number;
  sameIpLowRecentCount24h: number;
  sameIpTotalRecentCount24h: number;
  isWithinVerifiedCooldown14d: boolean;
}

export interface ExistingRaterReview {
  id: number;
  moderationStatus: string;
  lastRatedAt: Date;
  isVerifiedStay: boolean;
}

function getReviewHashSecret(): string {
  return (
    process.env.PGDESK_RESET_OTP_HMAC_KEY?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    'pgmantra-review-signal-v1'
  );
}

/**
 * Generates a short deterministic one-way digest for IP/device rate-limiting without storing PII.
 */
export function hashReviewSignal(raw: string): string {
  const normalized = raw.trim();
  if (!normalized) return '';
  return createHmac('sha256', getReviewHashSecret())
    .update(normalized)
    .digest('hex')
    .slice(0, 32);
}

function parseMetaRecord(raw: unknown): StoredPropertyReviewMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const subRatings = sanitizeSubFeatureRatings(
    obj.subRatings && typeof obj.subRatings === 'object'
      ? (obj.subRatings as Record<string, unknown>)
      : undefined
  );
  const exactOverall = Number(obj.exactOverall);
  const trustWeight = Number(obj.trustWeight);
  const propertyId = Number(obj.propertyId);

  return {
    propertyId: Number.isFinite(propertyId) ? propertyId : 0,
    subRatings,
    exactOverall: Number.isFinite(exactOverall) && exactOverall >= 1 ? exactOverall : 0,
    trustWeight: Number.isFinite(trustWeight) && trustWeight > 0 ? trustWeight : 1,
    ipHash: typeof obj.ipHash === 'string' ? obj.ipHash : '',
    deviceHash: typeof obj.deviceHash === 'string' ? obj.deviceHash : '',
    anomalyReason: typeof obj.anomalyReason === 'string' ? obj.anomalyReason : '',
  };
}

export async function loadPropertyReviewMetaMap(
  executor: DbExecutor,
  reviewIds: number[]
): Promise<Map<number, StoredPropertyReviewMeta>> {
  const result = new Map<number, StoredPropertyReviewMeta>();
  const uniqueIds = Array.from(new Set(reviewIds.filter((id) => Number.isInteger(id) && id > 0)));
  if (uniqueIds.length === 0) return result;

  const rows = await executor
    .select({
      entityId: schema.auditLogs.entityId,
      metadata: schema.auditLogs.metadata,
    })
    .from(schema.auditLogs)
    .where(
      and(
        eq(schema.auditLogs.entityType, PROPERTY_REVIEW_META_ENTITY_TYPE),
        inArray(
          schema.auditLogs.entityId,
          uniqueIds.map((id) => String(id))
        )
      )
    )
    .orderBy(desc(schema.auditLogs.id));

  for (const row of rows) {
    const id = Number(row.entityId);
    if (!Number.isInteger(id) || result.has(id)) continue;
    const parsed = parseMetaRecord(row.metadata);
    if (parsed) {
      result.set(id, parsed);
    }
  }
  return result;
}

export async function recordPropertyReviewMetaTx(
  tx: DbExecutor,
  params: {
    organizationId: number;
    reviewId: number;
    propertyId: number;
    actorUserId: number | null;
    actorName: string;
    subRatings: SubFeatureRatings;
    exactOverall: number;
    trustWeight: number;
    ipHash: string;
    deviceHash: string;
    anomalyReason: string;
  }
): Promise<void> {
  await tx.insert(schema.auditLogs).values({
    organizationId: params.organizationId,
    actorUserId: params.actorUserId,
    actorName: params.actorName.slice(0, 120) || 'Public Rater',
    actorRole: params.actorUserId ? 'RESIDENT' : 'PUBLIC',
    action: PROPERTY_REVIEW_META_ACTION,
    entityType: PROPERTY_REVIEW_META_ENTITY_TYPE,
    entityId: String(params.reviewId),
    metadata: {
      propertyId: params.propertyId,
      subRatings: params.subRatings,
      exactOverall: params.exactOverall,
      trustWeight: params.trustWeight,
      ipHash: params.ipHash,
      deviceHash: params.deviceHash,
      anomalyReason: params.anomalyReason,
    },
  });
}

export async function loadRecentReviewAntiSpamSignals(
  executor: DbExecutor,
  params: {
    propertyId: number;
    deviceHash: string;
    ipHash: string;
    reviewerUserId: number | null;
    now?: Date;
  }
): Promise<ReviewAntiSpamSignals> {
  const nowMs = (params.now ?? new Date()).getTime();
  const cutoff24h = new Date(nowMs - 24 * 60 * 60 * 1000);
  const cutoff6h = new Date(nowMs - 6 * 60 * 60 * 1000);
  const cutoff2h = new Date(nowMs - 2 * 60 * 60 * 1000);
  const cutoff14d = new Date(nowMs - 14 * 24 * 60 * 60 * 1000);

  const [recentReviews, verifiedUserRecent] = await Promise.all([
    executor
      .select({
        id: schema.propertyReviews.id,
        rating: schema.propertyReviews.rating,
        isVerifiedStay: schema.propertyReviews.isVerifiedStay,
        reviewerUserId: schema.propertyReviews.reviewerUserId,
        createdAt: schema.propertyReviews.createdAt,
        updatedAt: schema.propertyReviews.updatedAt,
      })
      .from(schema.propertyReviews)
      .where(
        and(
          eq(schema.propertyReviews.propertyId, params.propertyId),
          or(
            gt(schema.propertyReviews.updatedAt, cutoff24h),
            gt(schema.propertyReviews.createdAt, cutoff24h)
          )
        )
      ),
    params.reviewerUserId != null
      ? executor
          .select({ id: schema.propertyReviews.id })
          .from(schema.propertyReviews)
          .where(
            and(
              eq(schema.propertyReviews.propertyId, params.propertyId),
              eq(schema.propertyReviews.reviewerUserId, params.reviewerUserId),
              or(
                gt(schema.propertyReviews.updatedAt, cutoff14d),
                gt(schema.propertyReviews.createdAt, cutoff14d)
              )
            )
          )
          .limit(1)
      : Promise.resolve([]),
  ]);

  const metaMap = await loadPropertyReviewMetaMap(
    executor,
    recentReviews.map((r) => r.id)
  );

  let recentLowUnverifiedIn6h = 0;
  let recentTotalUnverifiedIn2h = 0;
  let sameDeviceRecentCount24h = 0;
  let sameIpLowRecentCount24h = 0;
  let sameIpTotalRecentCount24h = 0;

  for (const row of recentReviews) {
    const meta = metaMap.get(row.id);
    const touchedAt = (row as { updatedAt?: Date }).updatedAt ?? row.createdAt;
    const createdMs = new Date(touchedAt).getTime();
    const score = meta && meta.exactOverall >= 1 ? meta.exactOverall : row.rating;
    const isLow = score <= 2.2;

    if (!row.isVerifiedStay) {
      if (createdMs >= cutoff2h.getTime()) {
        recentTotalUnverifiedIn2h += 1;
      }
      if (createdMs >= cutoff6h.getTime() && isLow) {
        recentLowUnverifiedIn6h += 1;
      }
      if (params.ipHash && meta?.ipHash === params.ipHash) {
        sameIpTotalRecentCount24h += 1;
        if (isLow) {
          sameIpLowRecentCount24h += 1;
        }
      }
    }

    const matchesDevice = Boolean(params.deviceHash && meta?.deviceHash === params.deviceHash);
    const matchesUser = Boolean(
      params.reviewerUserId != null && row.reviewerUserId === params.reviewerUserId
    );
    if (matchesDevice || matchesUser) {
      sameDeviceRecentCount24h += 1;
    }
  }

  return {
    recentLowUnverifiedIn6h,
    recentTotalUnverifiedIn2h,
    sameDeviceRecentCount24h,
    sameIpLowRecentCount24h,
    sameIpTotalRecentCount24h,
    isWithinVerifiedCooldown14d: verifiedUserRecent.length > 0,
  };
}

/**
 * Finds the most recent prior rating submitted by the same user account or anonymous device
 * for this hostel (across all time) so re-rating updates their single vote instead of stacking rows.
 */
export async function findExistingReviewForRater(
  executor: DbExecutor,
  params: {
    propertyId: number;
    deviceHash: string;
    reviewerUserId: number | null;
  }
): Promise<ExistingRaterReview | null> {
  if (params.reviewerUserId == null && !params.deviceHash) {
    return null;
  }

  const rows = await executor
    .select({
      id: schema.propertyReviews.id,
      reviewerUserId: schema.propertyReviews.reviewerUserId,
      isVerifiedStay: schema.propertyReviews.isVerifiedStay,
      moderationStatus: schema.propertyReviews.moderationStatus,
      createdAt: schema.propertyReviews.createdAt,
      updatedAt: schema.propertyReviews.updatedAt,
    })
    .from(schema.propertyReviews)
    .where(eq(schema.propertyReviews.propertyId, params.propertyId))
    .orderBy(desc(schema.propertyReviews.updatedAt), desc(schema.propertyReviews.id))
    .limit(500);

  if (rows.length === 0) return null;

  if (params.reviewerUserId != null) {
    const byUser = rows.find((r) => r.reviewerUserId === params.reviewerUserId);
    if (byUser) {
      return {
        id: byUser.id,
        moderationStatus: byUser.moderationStatus,
        lastRatedAt: new Date((byUser as { updatedAt?: Date }).updatedAt ?? byUser.createdAt),
        isVerifiedStay: byUser.isVerifiedStay,
      };
    }
  }

  if (params.deviceHash) {
    const metaMap = await loadPropertyReviewMetaMap(
      executor,
      rows.map((r) => r.id)
    );
    const byDevice = rows.find((r) => metaMap.get(r.id)?.deviceHash === params.deviceHash);
    if (byDevice) {
      return {
        id: byDevice.id,
        moderationStatus: byDevice.moderationStatus,
        lastRatedAt: new Date((byDevice as { updatedAt?: Date }).updatedAt ?? byDevice.createdAt),
        isVerifiedStay: byDevice.isVerifiedStay,
      };
    }
  }

  return null;
}
