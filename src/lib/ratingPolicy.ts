export const RATING_FEATURE_KEYS = [
  'food',
  'ambience',
  'maintenance',
  'cleanliness',
  'safety',
  'valueForMoney',
] as const;

export type RatingFeatureKey = (typeof RATING_FEATURE_KEYS)[number];

export interface RatingFeatureMeta {
  key: RatingFeatureKey;
  label: string;
  shortLabel: string;
  optional?: boolean;
}

export const RATING_FEATURES: readonly RatingFeatureMeta[] = [
  { key: 'food', label: 'Food & Mess', shortLabel: 'Food', optional: true },
  { key: 'ambience', label: 'Ambience & Rooms', shortLabel: 'Ambience' },
  { key: 'maintenance', label: 'Maintenance & Repairs', shortLabel: 'Maintenance' },
  { key: 'cleanliness', label: 'Cleanliness & Hygiene', shortLabel: 'Cleanliness' },
  { key: 'safety', label: 'Safety & Management', shortLabel: 'Safety' },
  { key: 'valueForMoney', label: 'Value for Money', shortLabel: 'Value' },
] as const;

export const RATING_SCALE_LABELS: Record<1 | 2 | 3 | 4 | 5, string> = {
  1: 'Poor',
  2: 'Fair',
  3: 'Okay',
  4: 'Good',
  5: 'Excellent',
};

export type SubFeatureRatings = Partial<Record<RatingFeatureKey, number | null>>;

export interface FeatureScoreSummary {
  key: RatingFeatureKey;
  label: string;
  shortLabel: string;
  score: number;
  count: number;
}

export interface RatingAggregateInput {
  rating: number;
  isVerifiedStay?: boolean;
  subRatings?: SubFeatureRatings | null;
  exactOverall?: number | null;
  trustWeight?: number | null;
}

export interface HostelRatingAggregate {
  reviewCount: number;
  verifiedCount: number;
  avgRating: number | null;
  rawAvgRating: number | null;
  featureScores: FeatureScoreSummary[];
  bestFeatures: FeatureScoreSummary[];
  ratingDistribution: Record<1 | 2 | 3 | 4 | 5, number>;
}

const BAYESIAN_CONFIDENCE_C = 1.0;
const BAYESIAN_GLOBAL_PRIOR_M = 3.8;

export function sanitizeSubFeatureRatings(
  input: Record<string, unknown> | null | undefined
): SubFeatureRatings {
  const clean: SubFeatureRatings = {};
  if (!input || typeof input !== 'object') return clean;

  for (const key of RATING_FEATURE_KEYS) {
    const raw = input[key];
    if (raw === null || raw === undefined || raw === '') continue;
    const num = Number(raw);
    if (Number.isInteger(num) && num >= 1 && num <= 5) {
      clean[key] = num;
    }
  }
  return clean;
}

export function computeOverallScaleRating(subRatings: SubFeatureRatings): {
  exactOverall: number;
  roundedRating: number;
  ratedCount: number;
} {
  const values: number[] = [];
  for (const key of RATING_FEATURE_KEYS) {
    const val = subRatings[key];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 1 && val <= 5) {
      values.push(val);
    }
  }
  if (values.length === 0) {
    return { exactOverall: 0, roundedRating: 0, ratedCount: 0 };
  }
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
  const exactOverall = Math.round(mean * 10) / 10;
  const roundedRating = Math.min(5, Math.max(1, Math.round(mean)));
  return { exactOverall, roundedRating, ratedCount: values.length };
}

export function computeHostelRatingAggregate(
  reviews: readonly RatingAggregateInput[]
): HostelRatingAggregate {
  const distribution: Record<1 | 2 | 3 | 4 | 5, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const featureSums = new Map<RatingFeatureKey, { weightedSum: number; weightTotal: number; count: number }>();

  if (!reviews || reviews.length === 0) {
    return {
      reviewCount: 0,
      verifiedCount: 0,
      avgRating: null,
      rawAvgRating: null,
      featureScores: [],
      bestFeatures: [],
      ratingDistribution: distribution,
    };
  }

  let verifiedCount = 0;
  let verifiedOrBaselineSum = 0;
  let verifiedOrBaselineWeight = 0;

  // First pass: estimate baseline rating from verified stays (or non-extreme ratings) for outlier protection
  for (const rev of reviews) {
    const score =
      typeof rev.exactOverall === 'number' && Number.isFinite(rev.exactOverall) && rev.exactOverall >= 1
        ? rev.exactOverall
        : rev.rating;
    const baseW = rev.isVerifiedStay ? 1.5 : 1.0;
    if (rev.isVerifiedStay || score > 1.5) {
      verifiedOrBaselineSum += score * baseW;
      verifiedOrBaselineWeight += baseW;
    }
  }
  const baselineEstimate =
    verifiedOrBaselineWeight > 0 ? verifiedOrBaselineSum / verifiedOrBaselineWeight : null;

  let weightedScoreSum = 0;
  let totalWeight = 0;
  let rawSum = 0;

  for (const rev of reviews) {
    const score =
      typeof rev.exactOverall === 'number' && Number.isFinite(rev.exactOverall) && rev.exactOverall >= 1
        ? Math.min(5, Math.max(1, rev.exactOverall))
        : Math.min(5, Math.max(1, rev.rating));

    const roundedStar = Math.min(5, Math.max(1, Math.round(score))) as 1 | 2 | 3 | 4 | 5;
    distribution[roundedStar] += 1;
    rawSum += score;

    if (rev.isVerifiedStay) verifiedCount += 1;

    // Trust weight: verified residents carry 1.5x; unverified extreme negative outliers against a strong baseline are dampened to 0.35x
    let weight =
      typeof rev.trustWeight === 'number' && Number.isFinite(rev.trustWeight) && rev.trustWeight > 0
        ? rev.trustWeight
        : rev.isVerifiedStay
          ? 1.5
          : 1.0;

    if (
      !rev.isVerifiedStay &&
      rev.trustWeight == null &&
      baselineEstimate !== null &&
      baselineEstimate >= 3.8 &&
      score <= 1.5 &&
      reviews.length >= 2
    ) {
      weight = 0.35;
    }

    weightedScoreSum += score * weight;
    totalWeight += weight;

    const cleanSubs = sanitizeSubFeatureRatings(rev.subRatings as Record<string, unknown> | undefined);
    for (const feature of RATING_FEATURES) {
      const fVal = cleanSubs[feature.key];
      if (typeof fVal !== 'number') continue;
      const existing = featureSums.get(feature.key) ?? {
        weightedSum: 0,
        weightTotal: 0,
        count: 0,
      };
      existing.weightedSum += fVal * weight;
      existing.weightTotal += weight;
      existing.count += 1;
      featureSums.set(feature.key, existing);
    }
  }

  // Smooth very small unverified samples gently with Bayesian prior so 1 troll doesn't nuke a listing
  const useBayesianPrior = verifiedCount === 0 && reviews.length < 3;
  const avgRating = useBayesianPrior
    ? Math.round(
        ((BAYESIAN_CONFIDENCE_C * BAYESIAN_GLOBAL_PRIOR_M + weightedScoreSum) /
          (BAYESIAN_CONFIDENCE_C + totalWeight)) *
          10
      ) / 10
    : Math.round((weightedScoreSum / totalWeight) * 10) / 10;

  const rawAvgRating = Math.round((rawSum / reviews.length) * 10) / 10;

  const featureScores: FeatureScoreSummary[] = [];
  for (const feature of RATING_FEATURES) {
    const agg = featureSums.get(feature.key);
    if (!agg || agg.count === 0 || agg.weightTotal <= 0) continue;
    const score = Math.round((agg.weightedSum / agg.weightTotal) * 10) / 10;
    featureScores.push({
      key: feature.key,
      label: feature.label,
      shortLabel: feature.shortLabel,
      score,
      count: agg.count,
    });
  }

  featureScores.sort((a, b) => b.score - a.score || b.count - a.count);

  const highRated = featureScores.filter((f) => f.score >= 3.8);
  const bestFeatures = (highRated.length > 0 ? highRated : featureScores).slice(0, 3);

  return {
    reviewCount: reviews.length,
    verifiedCount,
    avgRating,
    rawAvgRating,
    featureScores,
    bestFeatures,
    ratingDistribution: distribution,
  };
}

export function formatSubFeatureSummaryText(subRatings?: SubFeatureRatings | null): string {
  const clean = sanitizeSubFeatureRatings(subRatings as Record<string, unknown> | undefined);
  const parts: string[] = [];
  for (const feature of RATING_FEATURES) {
    const val = clean[feature.key];
    if (typeof val === 'number') {
      parts.push(`${feature.shortLabel}: ${val}/5`);
    }
  }
  return parts.join(' · ');
}

export interface AntiSpamEvaluationInput {
  isVerifiedStay: boolean;
  exactOverall: number;
  subRatings: SubFeatureRatings;
  recentLowUnverifiedIn6h: number;
  recentTotalUnverifiedIn2h: number;
  sameDeviceRecentCount24h: number;
  sameIpLowRecentCount24h: number;
  sameIpTotalRecentCount24h: number;
}

export type AntiSpamDecision =
  | {
      action: 'COOLDOWN';
      status: 429;
      trustWeight: number;
      reason: string;
      message: string;
    }
  | {
      action: 'HOLD_SPIKE';
      moderationStatus: 'PENDING';
      trustWeight: number;
      reason: string;
      message: string;
    }
  | {
      action: 'APPROVE';
      moderationStatus: 'APPROVED';
      trustWeight: number;
      reason: string;
      message: string;
    };

export function evaluateAntiSpamDecision(input: AntiSpamEvaluationInput): AntiSpamDecision {
  // 1. Device/user cooldown: prevent same user/browser from repeatedly submitting on one hostel within 24h
  if (input.sameDeviceRecentCount24h >= 1) {
    return {
      action: 'COOLDOWN',
      status: 429,
      trustWeight: 0,
      reason: 'DEVICE_COOLDOWN_24H',
      message:
        'You already submitted a rating for this hostel recently. To keep ratings fair, please wait 24 hours before rating again.',
    };
  }

  // 2. Verified hostel residents always bypass spike queues and network IP throttling (safe on shared hostel Wi-Fi!)
  if (input.isVerifiedStay) {
    return {
      action: 'APPROVE',
      moderationStatus: 'APPROVED',
      trustWeight: 1.5,
      reason: 'VERIFIED_STAY',
      message: 'Rating published! Your Verified Resident feedback has been added.',
    };
  }

  // 3. Per-IP burst ceiling for unverified guests (allows multiple students on same hostel Wi-Fi, blocks script spam)
  if (input.sameIpTotalRecentCount24h >= 6) {
    return {
      action: 'COOLDOWN',
      status: 429,
      trustWeight: 0,
      reason: 'IP_BURST_COOLDOWN_24H',
      message:
        'Too many ratings were sent from this internet connection today. Log in with your resident account or try again tomorrow.',
    };
  }

  const values = Object.values(input.subRatings).filter((v): v is number => typeof v === 'number');
  const isAllMinimum = values.length >= 3 && values.every((v) => v === 1);
  const isLowRating = input.exactOverall <= 2.2;

  // 4. Coordinated review-bombing spike protection: hold suspicious low bursts without blocking genuine users
  if (
    (isLowRating && input.recentLowUnverifiedIn6h >= 3) ||
    input.recentTotalUnverifiedIn2h >= 5 ||
    (isAllMinimum && input.sameIpLowRecentCount24h >= 1)
  ) {
    return {
      action: 'HOLD_SPIKE',
      moderationStatus: 'PENDING',
      trustWeight: 0.4,
      reason:
        isAllMinimum && input.sameIpLowRecentCount24h >= 1
          ? 'REPEAT_LOW_SCALE_IP_HOLD'
          : 'REVIEW_BOMB_SPIKE_HOLD',
      message:
        'Thank you for rating! Because this hostel received unusual rating activity today, your rating is in quick verification before updating the public score.',
    };
  }

  // 5. Normal unverified submission (all-minimum ratings get slightly gentler baseline weight until verified)
  const trustWeight = isAllMinimum ? 0.65 : 1.0;
  return {
    action: 'APPROVE',
    moderationStatus: 'APPROVED',
    trustWeight,
    reason: 'STANDARD_PUBLIC_RATING',
    message: 'Rating published! Thank you for helping students compare hostels.',
  };
}
