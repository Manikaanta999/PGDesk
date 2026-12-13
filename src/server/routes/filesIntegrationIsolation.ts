import { createHash } from 'node:crypto';

export const FILE_INTEGRATION_RUN_PREFIX = 'pg-files-lifecycle-int';
export const FILE_INTEGRATION_CURSOR_TEST_PREFIX = 'cron:cleanup-uploads:stage-b-cursor:test:';
export const DEFAULT_PRODUCTION_STAGE_B_CURSOR_KEY = 'cron:cleanup-uploads:stage-b-cursor:v1';
export const STAGE_B_CURSOR_SENTINEL_CUTOFF = new Date('9000-01-01T00:00:00.000Z');
export const KNOWN_STAGE_B_CURSOR_LABELS = [
  'cas',
  'stage-b-5k',
  'skip-locked',
  'stage-c-cas',
] as const;

const ORG_SLUG_NONCE_PATTERN =
  /^pg-files-lifecycle-int-org-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-/i;

/** Computes the exact SHA-256 hex digest stored by checkRateLimit in rate_limit_buckets.key_hash. */
export function hashRateLimitBucketKey(rawKey: string): string {
  return createHash('sha256').update(rawKey.trim()).digest('hex');
}

export function buildIntegrationOrgSlug(runNonce: string, suffix: string): string {
  return `${FILE_INTEGRATION_RUN_PREFIX}-org-${runNonce}-${suffix}`;
}

export function buildIntegrationPropertySlug(runNonce: string, suffix: string): string {
  return `${FILE_INTEGRATION_RUN_PREFIX}-prop-${runNonce}-${suffix}`;
}

export function buildIntegrationUserEmail(runNonce: string, suffix: string): string {
  return `${FILE_INTEGRATION_RUN_PREFIX}-${runNonce}-${suffix}@example.test`;
}

export function extractRunNonceFromOrgSlug(slug: string): string | null {
  const match = ORG_SLUG_NONCE_PATTERN.exec(slug.trim());
  return match ? match[1]!.toLowerCase() : null;
}

export function buildStageBCursorKeyForRun(runNonce: string, label: string): string {
  return `${FILE_INTEGRATION_CURSOR_TEST_PREFIX}${runNonce}:${label}`;
}

export function buildUploadRateLimitKeyHash(userId: number): string {
  return hashRateLimitBucketKey(`file-upload:${userId}`);
}

export function isProductionStageBCursorIdentifier(
  keyHash: string,
  productionCursorKey = DEFAULT_PRODUCTION_STAGE_B_CURSOR_KEY
): boolean {
  return keyHash === productionCursorKey || keyHash === hashRateLimitBucketKey(productionCursorKey);
}

/**
 * Derives every rate_limit_buckets key_hash identifier (both SHA-256 hashed and raw cursor key)
 * for an integration test run, while strictly excluding the production cursor identifiers.
 */
export function collectRunRateLimitCleanupIdentifiers(params: {
  cursorKeys: readonly string[];
  userIds?: readonly number[];
  productionCursorKey?: string;
}): string[] {
  const prodKey = params.productionCursorKey ?? DEFAULT_PRODUCTION_STAGE_B_CURSOR_KEY;
  const result: string[] = [];
  const seen = new Set<string>();

  const add = (candidate: string) => {
    if (!candidate || seen.has(candidate)) return;
    if (isProductionStageBCursorIdentifier(candidate, prodKey)) return;
    seen.add(candidate);
    result.push(candidate);
  };

  for (const cursorKey of params.cursorKeys) {
    add(hashRateLimitBucketKey(cursorKey));
    add(cursorKey);
  }
  for (const userId of params.userIds ?? []) {
    if (Number.isSafeInteger(userId) && userId > 0) {
      add(buildUploadRateLimitKeyHash(userId));
    }
  }
  return result;
}

/**
 * Computes candidate rate_limit_buckets key_hash lookups for any previously interrupted runs
 * identified from stale organizations and their users.
 */
export function buildStaleBucketLookupCandidates(params: {
  staleOrgSlugs: readonly string[];
  staleUserIds?: readonly number[];
  labels?: readonly string[];
  productionCursorKey?: string;
}): string[] {
  const labels = params.labels ?? KNOWN_STAGE_B_CURSOR_LABELS;
  const cursorKeys: string[] = [];
  const seenNonces = new Set<string>();

  for (const slug of params.staleOrgSlugs) {
    const nonce = extractRunNonceFromOrgSlug(slug);
    if (!nonce || seenNonces.has(nonce)) continue;
    seenNonces.add(nonce);
    for (const label of labels) {
      cursorKeys.push(buildStageBCursorKeyForRun(nonce, label));
    }
  }

  return collectRunRateLimitCleanupIdentifiers({
    cursorKeys,
    userIds: params.staleUserIds,
    productionCursorKey: params.productionCursorKey,
  });
}

export function findStaleIntegrationFixtures(params: {
  staleOrgs: ReadonlyArray<{ id: number; slug: string }>;
  sentinelBuckets: ReadonlyArray<{ keyHash: string; resetAt: Date | string }>;
  matchedKeyHashBuckets: ReadonlyArray<{ keyHash: string }>;
  productionCursorKey?: string;
}): {
  hasStaleState: boolean;
  staleOrgs: Array<{ id: number; slug: string }>;
  staleBucketKeyHashes: string[];
} {
  const prodKey = params.productionCursorKey ?? DEFAULT_PRODUCTION_STAGE_B_CURSOR_KEY;
  const bucketKeys = new Set<string>();

  for (const row of params.sentinelBuckets) {
    if (isProductionStageBCursorIdentifier(row.keyHash, prodKey)) continue;
    const resetMs =
      row.resetAt instanceof Date ? row.resetAt.getTime() : Date.parse(String(row.resetAt));
    if (Number.isFinite(resetMs) && resetMs >= STAGE_B_CURSOR_SENTINEL_CUTOFF.getTime()) {
      bucketKeys.add(row.keyHash);
    }
  }

  for (const row of params.matchedKeyHashBuckets) {
    if (!isProductionStageBCursorIdentifier(row.keyHash, prodKey)) {
      bucketKeys.add(row.keyHash);
    }
  }

  const staleOrgs = params.staleOrgs.map((org) => ({ id: org.id, slug: org.slug }));
  const staleBucketKeyHashes = Array.from(bucketKeys).sort();
  return {
    hasStaleState: staleOrgs.length > 0 || staleBucketKeyHashes.length > 0,
    staleOrgs,
    staleBucketKeyHashes,
  };
}

export function assertNoStaleIntegrationFixtures(params: {
  staleOrgs: ReadonlyArray<{ id: number; slug: string }>;
  sentinelBuckets: ReadonlyArray<{ keyHash: string; resetAt: Date | string }>;
  matchedKeyHashBuckets: ReadonlyArray<{ keyHash: string }>;
  productionCursorKey?: string;
}): void {
  const detection = findStaleIntegrationFixtures(params);
  if (!detection.hasStaleState) return;

  const parts: string[] = [];
  if (detection.staleOrgs.length > 0) {
    parts.push(
      `organizations=[${detection.staleOrgs.map((o) => `${o.id}:${o.slug}`).join(', ')}]`
    );
  }
  if (detection.staleBucketKeyHashes.length > 0) {
    parts.push(`rate_limit_buckets=[${detection.staleBucketKeyHashes.join(', ')}]`);
  }
  throw new Error(
    `Refusing to start: detected stale fixtures from an interrupted ${FILE_INTEGRATION_RUN_PREFIX} run (${parts.join('; ')}).`
  );
}
