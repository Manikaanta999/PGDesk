import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { test } from 'node:test';
import express from 'express';
import {
  computeHostelRatingAggregate,
  computeOverallScaleRating,
  evaluateAntiSpamDecision,
  formatSubFeatureSummaryText,
  sanitizeSubFeatureRatings,
} from '../lib/ratingPolicy.ts';
import { publicPropertyReviewSchema } from '../lib/validation.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import * as schema from '../db/schema.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'rating_system_test_unused';
process.env.SQL_USER = 'rating_system_test_unused';
process.env.SQL_PASSWORD = 'rating_system_test_unused';

const [
  {
    findExistingReviewForRater,
    hashReviewSignal,
    loadPropertyReviewMetaMap,
    loadRecentReviewAntiSpamSignals,
  },
  { createPlatformDirectoryHostelsRouter },
] = await Promise.all([
  import('./propertyReviewMeta.ts'),
  import('./routes/platformDirectoryHostels.ts'),
]);

function startServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0);
    server.once('listening', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Invalid test server address'));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.once('error', reject);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

test('Validation accepts purely scale-based subRatings without text comment or star dropdown', () => {
  const fullScale = publicPropertyReviewSchema.safeParse({
    reviewerName: 'Karthik Reddy',
    stayDurationLabel: '8 months',
    subRatings: {
      food: 5,
      ambience: 4,
      maintenance: 4,
      cleanliness: 5,
      safety: 5,
      valueForMoney: 4,
    },
    clientToken: 'device-token-123',
  });
  assert.equal(fullScale.success, true);

  const nonMessHostel = publicPropertyReviewSchema.safeParse({
    reviewerName: 'Ananya',
    subRatings: {
      food: null,
      ambience: 5,
      maintenance: 4,
      cleanliness: 5,
      safety: 5,
      valueForMoney: 5,
    },
  });
  assert.equal(nonMessHostel.success, true);

  const missingCoreScale = publicPropertyReviewSchema.safeParse({
    reviewerName: 'Ravi',
    subRatings: {
      food: 5,
      ambience: 4,
    },
  });
  assert.equal(missingCoreScale.success, false);
});

test('computeOverallScaleRating & Best Features calculation work for 6-scale and N/A food hostels', () => {
  const clean = sanitizeSubFeatureRatings({
    food: 5,
    ambience: 4,
    maintenance: 4,
    cleanliness: 5,
    safety: 5,
    valueForMoney: 4,
    ignoredField: 99,
  });
  assert.equal((clean as Record<string, unknown>).ignoredField, undefined);

  const overall = computeOverallScaleRating(clean);
  assert.equal(overall.ratedCount, 6);
  assert.equal(overall.exactOverall, 4.5);
  assert.equal(overall.roundedRating, 5);

  const nonMess = computeOverallScaleRating(
    sanitizeSubFeatureRatings({
      food: null,
      ambience: 4,
      maintenance: 3,
      cleanliness: 4,
      safety: 5,
      valueForMoney: 4,
    })
  );
  assert.equal(nonMess.ratedCount, 5);
  assert.equal(nonMess.exactOverall, 4);

  const formatted = formatSubFeatureSummaryText(clean);
  assert.match(formatted, /Food: 5\/5/);
  assert.match(formatted, /Safety: 5\/5/);

  const agg = computeHostelRatingAggregate([
    {
      rating: 5,
      isVerifiedStay: true,
      exactOverall: 4.5,
      subRatings: {
        food: 5,
        ambience: 4,
        maintenance: 4,
        cleanliness: 5,
        safety: 5,
        valueForMoney: 4,
      },
    },
    {
      rating: 4,
      isVerifiedStay: false,
      exactOverall: 4.2,
      subRatings: {
        food: 5,
        ambience: 4,
        maintenance: 3,
        cleanliness: 4,
        safety: 5,
        valueForMoney: 4,
      },
    },
  ]);

  assert.equal(agg.reviewCount, 2);
  assert.equal(agg.verifiedCount, 1);
  assert.equal(agg.bestFeatures.length, 3);
  assert.equal(agg.bestFeatures[0]?.key, 'food');
  assert.equal(agg.bestFeatures[0]?.score, 5);
  assert.equal(agg.bestFeatures[1]?.key, 'safety');
  assert.equal(agg.bestFeatures[1]?.score, 5);
});

test('Anti-spam engine resists coordinated 1/5 bombing via dampening, Bayesian prior, cooldowns, and spike holding queue', () => {
  // 1. Same device blocked for 24h cooldown
  const deviceRepeat = evaluateAntiSpamDecision({
    isVerifiedStay: false,
    exactOverall: 4.2,
    subRatings: { ambience: 4, maintenance: 4, cleanliness: 4, safety: 5, valueForMoney: 4 },
    recentLowUnverifiedIn6h: 0,
    recentTotalUnverifiedIn2h: 0,
    sameDeviceRecentCount24h: 1,
    sameIpLowRecentCount24h: 0,
    sameIpTotalRecentCount24h: 1,
  });
  assert.equal(deviceRepeat.action, 'COOLDOWN');
  if (deviceRepeat.action === 'COOLDOWN') {
    assert.equal(deviceRepeat.status, 429);
  }

  // 2. Genuine distinct student on shared hostel Wi-Fi (IP has 2 recent entries, new device token) is NOT blocked
  const sharedWifiStudent = evaluateAntiSpamDecision({
    isVerifiedStay: false,
    exactOverall: 4.4,
    subRatings: { food: 5, ambience: 4, maintenance: 4, cleanliness: 4, safety: 5, valueForMoney: 4 },
    recentLowUnverifiedIn6h: 0,
    recentTotalUnverifiedIn2h: 2,
    sameDeviceRecentCount24h: 0,
    sameIpLowRecentCount24h: 0,
    sameIpTotalRecentCount24h: 2,
  });
  assert.equal(sharedWifiStudent.action, 'APPROVE');

  // 3. Coordinated low-rating surge (>=3 low ratings in 6h) holds unverified 1/5 into PENDING queue
  const spikeLow = evaluateAntiSpamDecision({
    isVerifiedStay: false,
    exactOverall: 1.0,
    subRatings: { food: 1, ambience: 1, maintenance: 1, cleanliness: 1, safety: 1, valueForMoney: 1 },
    recentLowUnverifiedIn6h: 3,
    recentTotalUnverifiedIn2h: 3,
    sameDeviceRecentCount24h: 0,
    sameIpLowRecentCount24h: 0,
    sameIpTotalRecentCount24h: 1,
  });
  assert.equal(spikeLow.action, 'HOLD_SPIKE');
  if (spikeLow.action === 'HOLD_SPIKE') {
    assert.equal(spikeLow.moderationStatus, 'PENDING');
  }

  // 4. Verified tenant bypasses IP burst limit & spike queue so genuine residents are never silenced
  const verifiedDuringSpike = evaluateAntiSpamDecision({
    isVerifiedStay: true,
    exactOverall: 2.0,
    subRatings: { food: 2, ambience: 2, maintenance: 2, cleanliness: 2, safety: 2, valueForMoney: 2 },
    recentLowUnverifiedIn6h: 4,
    recentTotalUnverifiedIn2h: 6,
    sameDeviceRecentCount24h: 0,
    sameIpLowRecentCount24h: 4,
    sameIpTotalRecentCount24h: 6,
  });
  assert.equal(verifiedDuringSpike.action, 'APPROVE');
  if (verifiedDuringSpike.action === 'APPROVE') {
    assert.equal(verifiedDuringSpike.trustWeight, 1.5);
  }

  // 5. One isolated troll 1/5 against strong hostel baseline gets dampened instead of tanking score to 1.0
  const dampenedAgg = computeHostelRatingAggregate([
    { rating: 5, isVerifiedStay: true, exactOverall: 4.8 },
    { rating: 5, isVerifiedStay: true, exactOverall: 4.7 },
    { rating: 1, isVerifiedStay: false, exactOverall: 1.0 },
  ]);
  assert.ok((dampenedAgg.avgRating ?? 0) >= 4.2, `Expected >= 4.2, got ${dampenedAgg.avgRating}`);

  // 6. Single unverified 1/5 on fresh hostel uses Bayesian prior instead of showing 1.0
  const singleTrollAgg = computeHostelRatingAggregate([
    { rating: 1, isVerifiedStay: false, exactOverall: 1.0 },
  ]);
  assert.ok((singleTrollAgg.avgRating ?? 0) >= 2.3, `Expected Bayesian prior >= 2.3, got ${singleTrollAgg.avgRating}`);
});

test('hashReviewSignal obscures raw IPs and loadRecentReviewAntiSpamSignals tallies burst windows', async () => {
  const ipDigest = hashReviewSignal('203.0.113.42');
  assert.equal(ipDigest.length, 32);
  assert.equal(ipDigest.includes('203.0.113'), false);

  const deviceDigest = hashReviewSignal('browser-device-abc');
  const now = new Date('2026-12-26T12:00:00Z');
  const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);

  const reviewRows = [
    { id: 10, rating: 1, isVerifiedStay: false, reviewerUserId: null, createdAt: oneHourAgo },
    { id: 11, rating: 1, isVerifiedStay: false, reviewerUserId: null, createdAt: oneHourAgo },
    { id: 12, rating: 1, isVerifiedStay: false, reviewerUserId: null, createdAt: oneHourAgo },
  ];
  const auditRows = [
    {
      entityId: '10',
      metadata: { propertyId: 7, subRatings: { ambience: 1 }, exactOverall: 1, trustWeight: 1, ipHash: ipDigest, deviceHash: 'other1' },
    },
    {
      entityId: '11',
      metadata: { propertyId: 7, subRatings: { ambience: 1 }, exactOverall: 1, trustWeight: 1, ipHash: ipDigest, deviceHash: 'other2' },
    },
    {
      entityId: '12',
      metadata: { propertyId: 7, subRatings: { ambience: 1 }, exactOverall: 1, trustWeight: 1, ipHash: 'other-ip', deviceHash: deviceDigest },
    },
  ];

  const fakeExecutor = {
    select: () => ({
      from: (tbl: unknown) => ({
        where: () => {
          if (tbl === schema.propertyReviews) {
            return Promise.resolve(reviewRows);
          }
          return {
            orderBy: async () => auditRows,
          };
        },
      }),
    }),
    insert: () => ({ values: async () => [] }),
  } as unknown as Parameters<typeof loadRecentReviewAntiSpamSignals>[0];

  const metaMap = await loadPropertyReviewMetaMap(fakeExecutor, [10, 11, 12]);
  assert.equal(metaMap.size, 3);

  const signals = await loadRecentReviewAntiSpamSignals(fakeExecutor, {
    propertyId: 7,
    deviceHash: deviceDigest,
    ipHash: ipDigest,
    reviewerUserId: null,
    now,
  });

  assert.equal(signals.recentLowUnverifiedIn6h, 3);
  assert.equal(signals.recentTotalUnverifiedIn2h, 3);
  assert.equal(signals.sameDeviceRecentCount24h, 1);
  assert.equal(signals.sameIpTotalRecentCount24h, 2);
});

test('Platform Admin can list and moderate PENDING held ratings via directory router', async () => {
  const reviewRow = {
    id: 88,
    organizationId: 12,
    propertyId: 7,
    propertyName: 'Sri Sai Hostel',
    propertySlug: 'sri-sai-hostel',
    locality: 'Vadlamudi',
    city: 'Guntur',
    reviewerName: 'Bot Suspect',
    stayDurationLabel: 'Visitor',
    rating: 1,
    title: 'Overall 1.0/5 scale rating',
    comment: 'Ambience: 1/5',
    isVerifiedStay: false,
    moderationStatus: 'PENDING' as 'PENDING' | 'APPROVED' | 'HIDDEN',
    createdAt: new Date('2026-12-26T10:00:00Z'),
  };

  const fakeDb = {
    select: () => ({
      from: (tbl: unknown) => {
        if (tbl === schema.auditLogs) {
          return {
            where: () => ({
              orderBy: async () => [
                {
                  entityId: '88',
                  metadata: {
                    propertyId: 7,
                    subRatings: { ambience: 1, safety: 1, cleanliness: 1, maintenance: 1, valueForMoney: 1 },
                    exactOverall: 1,
                    trustWeight: 0.4,
                    ipHash: 'abc',
                    deviceHash: 'def',
                    anomalyReason: 'REVIEW_BOMB_SPIKE_HOLD',
                  },
                },
              ],
            }),
          };
        }
        return {
          innerJoin: () => ({
            where: () => ({
              orderBy: () => ({
                limit: async () => (reviewRow.moderationStatus === 'PENDING' ? [reviewRow] : []),
              }),
            }),
          }),
        };
      },
    }),
    transaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [reviewRow],
            }),
          }),
        }),
        update: () => ({
          set: (patch: { moderationStatus: 'APPROVED' | 'HIDDEN' }) => ({
            where: async () => {
              reviewRow.moderationStatus = patch.moderationStatus;
            },
          }),
        }),
        insert: () => ({
          values: async () => [],
        }),
      };
      return fn(tx);
    },
  } as unknown as typeof import('../db/index.ts').db;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthRequest).user = {
      id: 1,
      organizationId: 1,
      email: 'admin@pgmantra.in',
      phone: '',
      name: 'Platform Admin',
      role: 'OWNER',
      assignedPropertyIds: [],
    };
    next();
  });
  app.use('/api/platform/directory-hostels', createPlatformDirectoryHostelsRouter({ database: fakeDb }));

  const { server, baseUrl } = await startServer(app);
  try {
    const listRes = await fetch(`${baseUrl}/api/platform/directory-hostels/reviews/pending`);
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { reviews: Array<{ id: number; anomalyReason: string }> };
    assert.equal(listBody.reviews.length, 1);
    assert.equal(listBody.reviews[0]?.anomalyReason, 'REVIEW_BOMB_SPIKE_HOLD');

    const modRes = await fetch(`${baseUrl}/api/platform/directory-hostels/reviews/88/moderate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'HIDE' }),
    });
    assert.equal(modRes.status, 200);
    const modBody = (await modRes.json()) as { ok: boolean; moderationStatus: string };
    assert.equal(modBody.ok, true);
    assert.equal(modBody.moderationStatus, 'HIDDEN');
  } finally {
    await closeServer(server);
  }
});

test('findExistingReviewForRater locates prior user or device rating across time so re-rating updates single vote', async () => {
  const deviceDigest = hashReviewSignal('returning-guest-device-99');
  const fiveDaysAgo = new Date('2026-12-21T09:00:00Z');
  const twentyDaysAgo = new Date('2026-12-06T09:00:00Z');

  const priorRows = [
    {
      id: 41,
      reviewerUserId: 505,
      isVerifiedStay: true,
      moderationStatus: 'APPROVED',
      createdAt: twentyDaysAgo,
      updatedAt: twentyDaysAgo,
    },
    {
      id: 42,
      reviewerUserId: null,
      isVerifiedStay: false,
      moderationStatus: 'HIDDEN',
      createdAt: fiveDaysAgo,
      updatedAt: fiveDaysAgo,
    },
  ];
  const priorAuditRows = [
    {
      entityId: '41',
      metadata: {
        propertyId: 7,
        subRatings: { ambience: 5 },
        exactOverall: 5,
        trustWeight: 1.5,
        ipHash: 'ip1',
        deviceHash: 'verified-dev',
      },
    },
    {
      entityId: '42',
      metadata: {
        propertyId: 7,
        subRatings: { ambience: 1 },
        exactOverall: 1,
        trustWeight: 0.4,
        ipHash: 'ip2',
        deviceHash: deviceDigest,
      },
    },
  ];

  const fakeExecutor = {
    select: () => ({
      from: (tbl: unknown) => ({
        where: () => {
          if (tbl === schema.propertyReviews) {
            return {
              orderBy: () => ({
                limit: async () => priorRows,
              }),
            };
          }
          return {
            orderBy: async () => priorAuditRows,
          };
        },
      }),
    }),
    insert: () => ({ values: async () => [] }),
  } as unknown as Parameters<typeof findExistingReviewForRater>[0];

  const verifiedMatch = await findExistingReviewForRater(fakeExecutor, {
    propertyId: 7,
    deviceHash: 'brand-new-phone',
    reviewerUserId: 505,
  });
  assert.ok(verifiedMatch !== null);
  assert.equal(verifiedMatch.id, 41);
  assert.equal(verifiedMatch.isVerifiedStay, true);
  assert.equal(verifiedMatch.moderationStatus, 'APPROVED');

  const guestDeviceMatch = await findExistingReviewForRater(fakeExecutor, {
    propertyId: 7,
    deviceHash: deviceDigest,
    reviewerUserId: null,
  });
  assert.ok(guestDeviceMatch !== null);
  assert.equal(guestDeviceMatch.id, 42);
  assert.equal(guestDeviceMatch.moderationStatus, 'HIDDEN');

  const freshVisitorMatch = await findExistingReviewForRater(fakeExecutor, {
    propertyId: 7,
    deviceHash: hashReviewSignal('never-seen-device'),
    reviewerUserId: null,
  });
  assert.equal(freshVisitorMatch, null);
});
