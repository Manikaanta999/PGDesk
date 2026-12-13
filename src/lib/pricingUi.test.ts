import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from './api.ts';
import {
  createPricingDraft,
  getPricingErrorCode,
  getPricingErrorPayload,
  getPricingVersion,
  listPricingVersions,
  previewPricingEstimate,
  publishPricingVersion,
  requestPricingPublicationChallenge,
  retirePricingVersion,
  updatePricingDraft,
} from './pricingApi.ts';
import {
  createInitialDraftFormValues,
  draftFormValuesFromDetails,
  formatBasisPointsPercent,
  formatPaiseToINR,
  formatPaiseToRupeesInput,
  getSafeRetirementGuidance,
  isDraftFormDirty,
  mergeLatestDraftPreservingEdits,
  parsePercentInputToBasisPoints,
  parseRupeesInputToPaise,
  PG_INT4_MAX,
  toUpdateDraftPayload,
  validateDraftFormValues,
} from './pricingUi.ts';
import type { PricingVersionDetails } from './types/pricing.ts';

function makeDetails(overrides: Partial<PricingVersionDetails> = {}): PricingVersionDetails {
  return {
    versionId: 'launch-2026-12',
    offer: 'LAUNCH',
    effectiveFrom: '2026-12-01',
    status: 'DRAFT',
    revision: 1,
    firstPropertyMonthlyPaise: 5000,
    additionalPropertyMonthlyPaise: 5000,
    perBedMonthlyPaise: 100,
    minimumMonthlyPaise: 9900,
    annualDiscountBasisPoints: 1000,
    trialDurationDays: 30,
    priceLockMonths: 12,
    whatsappUtilityPerMessagePaise: 18,
    whatsappMarketingPerMessagePaise: 135,
    emailFreePerBedPerMonth: 10,
    inAppPerMessagePaise: 0,
    createdBy: { id: 1, name: 'Platform Admin' },
    createdAt: '2026-11-27T10:00:00.000Z',
    publishedBy: null,
    publishedAt: null,
    ...overrides,
  };
}

test('formatPaiseToINR formats exact paise without floating-point rounding', () => {
  assert.equal(formatPaiseToINR(0), '₹0');
  assert.equal(formatPaiseToINR(18), '₹0.18');
  assert.equal(formatPaiseToINR(135), '₹1.35');
  assert.equal(formatPaiseToINR(9900), '₹99');
  assert.equal(formatPaiseToINR(9950), '₹99.50');
  assert.equal(formatPaiseToINR(100000), '₹1,000');
  assert.equal(formatPaiseToINR(-1800), '-₹18');
  assert.equal(formatPaiseToINR(-1850), '-₹18.50');
  assert.throws(() => formatPaiseToINR(12.5), RangeError);
  assert.throws(() => formatPaiseToINR(Number.NaN), RangeError);
});

test('formatPaiseToRupeesInput and parseRupeesInputToPaise convert strictly without floats', () => {
  assert.equal(formatPaiseToRupeesInput(9900), '99');
  assert.equal(formatPaiseToRupeesInput(9950), '99.50');
  assert.equal(formatPaiseToRupeesInput(18), '0.18');
  assert.equal(formatPaiseToRupeesInput(0), '0');

  assert.deepEqual(parseRupeesInputToPaise('0'), { ok: true, value: 0 });
  assert.deepEqual(parseRupeesInputToPaise('0.18'), { ok: true, value: 18 });
  assert.deepEqual(parseRupeesInputToPaise('1.35'), { ok: true, value: 135 });
  assert.deepEqual(parseRupeesInputToPaise('99'), { ok: true, value: 9900 });
  assert.deepEqual(parseRupeesInputToPaise('99.5'), { ok: true, value: 9950 });
  assert.deepEqual(parseRupeesInputToPaise('99.50'), { ok: true, value: 9950 });
  assert.deepEqual(parseRupeesInputToPaise('19.99'), { ok: true, value: 1999 });

  assert.equal(parseRupeesInputToPaise('').ok, false);
  assert.equal(parseRupeesInputToPaise('-1').ok, false);
  assert.equal(parseRupeesInputToPaise('12.345').ok, false);
  assert.equal(parseRupeesInputToPaise('abc').ok, false);
  assert.equal(parseRupeesInputToPaise('1e5').ok, false);
  assert.equal(parseRupeesInputToPaise('999999999999999').ok, false);
});

test('basis points helpers format and parse percentages accurately', () => {
  assert.equal(formatBasisPointsPercent(0), '0%');
  assert.equal(formatBasisPointsPercent(1000), '10%');
  assert.equal(formatBasisPointsPercent(1500), '15%');
  assert.equal(formatBasisPointsPercent(1850), '18.5%');
  assert.equal(formatBasisPointsPercent(1825), '18.25%');
  assert.equal(formatBasisPointsPercent(10000), '100%');

  assert.deepEqual(parsePercentInputToBasisPoints('10'), { ok: true, value: 1000 });
  assert.deepEqual(parsePercentInputToBasisPoints('18.5'), { ok: true, value: 1850 });
  assert.deepEqual(parsePercentInputToBasisPoints('18.25'), { ok: true, value: 1825 });
  assert.equal(parsePercentInputToBasisPoints('-1').ok, false);
  assert.equal(parsePercentInputToBasisPoints('100.01').ok, false);
  assert.equal(parsePercentInputToBasisPoints('12.345').ok, false);
  assert.equal(parsePercentInputToBasisPoints('abc').ok, false);
});

test('draft initializers and validators mirror commercial defaults and server bounds', () => {
  const launch = createInitialDraftFormValues('LAUNCH', '2026-12-01');
  launch.versionId = 'launch-v2';
  const launchValidation = validateDraftFormValues(launch);
  assert.equal(launchValidation.valid, true);
  assert.deepEqual(launchValidation.payload, {
    versionId: 'launch-v2',
    offer: 'LAUNCH',
    effectiveFrom: '2026-12-01',
    firstPropertyMonthlyPaise: 5000,
    additionalPropertyMonthlyPaise: 5000,
    perBedMonthlyPaise: 100,
    minimumMonthlyPaise: 9900,
    annualDiscountBasisPoints: 1000,
    trialDurationDays: 30,
    priceLockMonths: 12,
    whatsappUtilityPerMessagePaise: 18,
    whatsappMarketingPerMessagePaise: 135,
    emailFreePerBedPerMonth: 10,
    inAppPerMessagePaise: 0,
  });

  const standard = createInitialDraftFormValues('STANDARD', '2026-12-01');
  standard.versionId = 'standard-v2';
  const stdValidation = validateDraftFormValues(standard);
  assert.equal(stdValidation.valid, true);
  assert.equal(stdValidation.payload?.firstPropertyMonthlyPaise, 9900);
  assert.equal(stdValidation.payload?.perBedMonthlyPaise, 300);
  assert.equal(stdValidation.payload?.minimumMonthlyPaise, 14900);
  assert.equal(stdValidation.payload?.annualDiscountBasisPoints, 1500);
  assert.equal(stdValidation.payload?.priceLockMonths, null);

  const invalid = {
    ...launch,
    versionId: '.bad-id',
    effectiveFrom: '2026-02-30',
    trialDurationDays: '0',
    priceLockMonths: String(PG_INT4_MAX + 1),
    inAppPerMessagePaise: 1 as unknown as 0,
  };
  const badResult = validateDraftFormValues(invalid);
  assert.equal(badResult.valid, false);
  assert.ok(badResult.errors.versionId);
  assert.ok(badResult.errors.effectiveFrom);
  assert.ok(badResult.errors.trialDurationDays);
  assert.ok(badResult.errors.priceLockMonths);
  assert.ok(badResult.errors.inAppPerMessagePaise);
});

test('dirty check, patch payload diff, and 409 conflict reload preserve admin edits', () => {
  const serverRev1 = makeDetails({ revision: 1, minimumMonthlyPaise: 9900, perBedMonthlyPaise: 100 });
  const baselineForm = draftFormValuesFromDetails(serverRev1);
  assert.equal(isDraftFormDirty(baselineForm, baselineForm), false);

  const adminEditedForm = {
    ...baselineForm,
    perBedMonthlyRupees: '2',
  };
  assert.equal(isDraftFormDirty(adminEditedForm, baselineForm), true);

  const validated = validateDraftFormValues(adminEditedForm);
  assert.equal(validated.valid, true);
  assert.equal(toUpdateDraftPayload(1, validateDraftFormValues(baselineForm).payload!, serverRev1), null);
  assert.deepEqual(toUpdateDraftPayload(1, validated.payload!, serverRev1), {
    revision: 1,
    perBedMonthlyPaise: 200,
  });

  // Another admin updated minimumMonthlyPaise to 12900 (rev 2)
  const serverRev2 = makeDetails({ revision: 2, minimumMonthlyPaise: 12900, perBedMonthlyPaise: 100 });
  const resolved = mergeLatestDraftPreservingEdits({
    currentForm: adminEditedForm,
    baselineForm,
    latestServerVersion: serverRev2,
  });

  assert.equal(resolved.latestRevision, 2);
  assert.equal(resolved.mergedForm.perBedMonthlyRupees, '2'); // Admin's edit preserved
  assert.equal(resolved.mergedForm.minimumMonthlyRupees, '129'); // Other admin's edit merged
  assert.deepEqual(resolved.preservedFields, ['perBedMonthlyRupees']);
  assert.deepEqual(resolved.conflictingFields, []);

  // Both admins edited perBedMonthlyRupees
  const serverRev2Conflict = makeDetails({ revision: 2, perBedMonthlyPaise: 150 });
  const resolvedConflict = mergeLatestDraftPreservingEdits({
    currentForm: adminEditedForm,
    baselineForm,
    latestServerVersion: serverRev2Conflict,
  });
  assert.equal(resolvedConflict.mergedForm.perBedMonthlyRupees, '2');
  assert.deepEqual(resolvedConflict.conflictingFields, ['perBedMonthlyRupees']);
});

test('getSafeRetirementGuidance mirrors server Asia/Kolkata policy', () => {
  const future = getSafeRetirementGuidance({
    target: {
      versionId: 'launch-future',
      offer: 'LAUNCH',
      effectiveFrom: '2026-12-15',
      status: 'PUBLISHED',
    },
    asOfDate: '2026-11-27',
  });
  assert.equal(future.likelySafe, true);
  assert.equal(future.reason, 'FUTURE_EFFECTIVE');

  const sole = getSafeRetirementGuidance({
    target: {
      versionId: 'launch-v1',
      offer: 'LAUNCH',
      effectiveFrom: '2026-11-01',
      status: 'PUBLISHED',
    },
    knownPublishedSameOffer: [
      {
        versionId: 'launch-v1',
        offer: 'LAUNCH',
        effectiveFrom: '2026-11-01',
        status: 'PUBLISHED',
      },
    ],
    hasCompletePublishedList: true,
    asOfDate: '2026-11-27',
  });
  assert.equal(sole.likelySafe, false);
  assert.equal(sole.reason, 'SOLE_EFFECTIVE');

  const fallback = getSafeRetirementGuidance({
    target: {
      versionId: 'launch-v2',
      offer: 'LAUNCH',
      effectiveFrom: '2026-11-20',
      status: 'PUBLISHED',
    },
    knownPublishedSameOffer: [
      {
        versionId: 'launch-v1',
        offer: 'LAUNCH',
        effectiveFrom: '2026-11-01',
        status: 'PUBLISHED',
      },
      {
        versionId: 'launch-v2',
        offer: 'LAUNCH',
        effectiveFrom: '2026-11-20',
        status: 'PUBLISHED',
      },
    ],
    hasCompletePublishedList: true,
    asOfDate: '2026-11-27',
  });
  assert.equal(fallback.likelySafe, false);
  assert.equal(fallback.reason, 'FALLBACK_TO_OLDER');

  const superseded = getSafeRetirementGuidance({
    target: {
      versionId: 'launch-v1',
      offer: 'LAUNCH',
      effectiveFrom: '2026-11-01',
      status: 'PUBLISHED',
    },
    knownPublishedSameOffer: [
      {
        versionId: 'launch-v1',
        offer: 'LAUNCH',
        effectiveFrom: '2026-11-01',
        status: 'PUBLISHED',
      },
      {
        versionId: 'launch-v2',
        offer: 'LAUNCH',
        effectiveFrom: '2026-11-20',
        status: 'PUBLISHED',
      },
    ],
    hasCompletePublishedList: true,
    asOfDate: '2026-11-27',
  });
  assert.equal(superseded.likelySafe, true);
  assert.equal(superseded.reason, 'SUPERSEDED_HISTORICAL');
});

test('pricingApi calls all 8 backend endpoints and preserves structured error codes', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body?: string }> = [];

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : undefined;
      calls.push({ url, method, body });

      if (url.startsWith('/api/platform/pricing-versions?')) {
        return new Response(
          JSON.stringify({ versions: [makeDetails()], total: 1, page: 2, pageSize: 10 }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === '/api/platform/pricing-versions/launch-v1' && method === 'GET') {
        return new Response(JSON.stringify(makeDetails({ versionId: 'launch-v1' })), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/platform/pricing-versions' && method === 'POST') {
        return new Response(JSON.stringify(makeDetails({ versionId: 'launch-v1' })), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/platform/pricing-versions/launch-v1' && method === 'PATCH') {
        return new Response(JSON.stringify(makeDetails({ versionId: 'launch-v1', revision: 2 })), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/platform/pricing-versions/preview' && method === 'POST') {
        return new Response(
          JSON.stringify({ isEstimate: true, currency: 'INR', totalPayablePaise: 11682 }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === '/api/platform/pricing-versions/launch-v1/publication-challenge') {
        return new Response(
          JSON.stringify({
            challengeId: 'ch-1',
            action: 'PUBLISH',
            versionId: 'launch-v1',
            revision: 2,
            effectiveFrom: '2026-12-01',
            expiresAt: '2026-11-27T10:05:00.000Z',
            deliveryChannel: 'EMAIL',
            maskedRecipient: 'ad***@pgdesk.in',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === '/api/platform/pricing-versions/launch-v1/publish') {
        return new Response(
          JSON.stringify(makeDetails({ versionId: 'launch-v1', status: 'PUBLISHED', revision: 2 })),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === '/api/platform/pricing-versions/launch-v1/retire') {
        return new Response(
          JSON.stringify(makeDetails({ versionId: 'launch-v1', status: 'RETIRED', revision: 2 })),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const hist = await listPricingVersions({
      offer: 'LAUNCH',
      status: 'DRAFT',
      page: 2,
      pageSize: 10,
    });
    assert.equal(hist.total, 1);

    const det = await getPricingVersion('launch-v1');
    assert.equal(det.versionId, 'launch-v1');

    const created = await createPricingDraft({
      versionId: 'launch-v1',
      offer: 'LAUNCH',
      effectiveFrom: '2026-12-01',
      firstPropertyMonthlyPaise: 5000,
      additionalPropertyMonthlyPaise: 5000,
      perBedMonthlyPaise: 100,
      minimumMonthlyPaise: 9900,
      annualDiscountBasisPoints: 1000,
      trialDurationDays: 30,
      priceLockMonths: 12,
      whatsappUtilityPerMessagePaise: 18,
      whatsappMarketingPerMessagePaise: 135,
      emailFreePerBedPerMonth: 10,
      inAppPerMessagePaise: 0,
    });
    assert.equal(created.revision, 1);

    const updated = await updatePricingDraft('launch-v1', {
      revision: 1,
      perBedMonthlyPaise: 200,
    });
    assert.equal(updated.revision, 2);

    const preview = await previewPricingEstimate({
      versionId: 'launch-v1',
      propertyCount: 1,
      billableBedCount: 30,
      billingInterval: 'MONTHLY',
      tax: { enabled: true, rateBasisPoints: 1800, description: 'GST 18%' },
    });
    assert.equal(preview.isEstimate, true);

    const challenge = await requestPricingPublicationChallenge('launch-v1', {
      action: 'PUBLISH',
      revision: 2,
      effectiveFrom: '2026-12-01',
    });
    assert.equal(challenge.maskedRecipient, 'ad***@pgdesk.in');

    const published = await publishPricingVersion('launch-v1', {
      challengeId: 'ch-1',
      otp: '123456',
      revision: 2,
      effectiveFrom: '2026-12-01',
    });
    assert.equal(published.status, 'PUBLISHED');

    const retired = await retirePricingVersion('launch-v1', {
      challengeId: 'ch-2',
      otp: '654321',
      revision: 2,
      effectiveFrom: '2026-12-01',
    });
    assert.equal(retired.status, 'RETIRED');

    assert.equal(calls.length, 8);

    // Verify 401, 403, 409, 429, 503 error payloads
    for (const errCase of [
      { status: 401, code: 'AUTHENTICATION_REQUIRED', extra: {} },
      { status: 403, code: 'FORBIDDEN', extra: {} },
      { status: 409, code: 'STALE_PRICING_VERSION', extra: { currentRevision: 4 } },
      { status: 429, code: 'OTP_RESEND_COOLDOWN', extra: { retryAfterSeconds: 27 } },
      { status: 503, code: 'STEP_UP_EMAIL_UNAVAILABLE', extra: {} },
    ]) {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ error: `Simulated ${errCase.code}`, code: errCase.code, ...errCase.extra }),
          { status: errCase.status, headers: { 'content-type': 'application/json' } }
        )) as typeof fetch;

      await assert.rejects(
        () =>
          requestPricingPublicationChallenge('launch-v1', {
            action: 'PUBLISH',
            revision: 1,
            effectiveFrom: '2026-12-01',
          }),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, errCase.status);
          assert.equal(getPricingErrorCode(err), errCase.code);
          const payload = getPricingErrorPayload(err);
          if (errCase.status === 409) assert.equal(payload?.currentRevision, 4);
          if (errCase.status === 429) assert.equal(payload?.retryAfterSeconds, 27);
          return true;
        }
      );
    }

    // Empty/whitespace versionId must reject client-side before calling fetch
    let fetchCalledOnBlank = false;
    globalThis.fetch = (async () => {
      fetchCalledOnBlank = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    for (const badId of ['', '   ', '\t\n']) {
      await assert.rejects(
        () => getPricingVersion(badId),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, 400);
          assert.equal(getPricingErrorCode(err), 'INVALID_PRICING_VERSION_ID');
          assert.equal(err.message, 'Pricing version ID is required.');
          return true;
        }
      );
      await assert.rejects(
        () => updatePricingDraft(badId, { revision: 1, perBedMonthlyPaise: 200 }),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, 400);
          assert.equal(getPricingErrorCode(err), 'INVALID_PRICING_VERSION_ID');
          return true;
        }
      );
    }
    assert.equal(fetchCalledOnBlank, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('isDraftFormDirty and mergeLatestDraftPreservingEdits compare numeric fields semantically', () => {
  const serverRev1 = makeDetails({
    revision: 1,
    minimumMonthlyPaise: 9900,
    annualDiscountBasisPoints: 1000,
    trialDurationDays: 30,
    priceLockMonths: 12,
  });
  const baselineForm = draftFormValuesFromDetails(serverRev1);

  const reformattedForm = {
    ...baselineForm,
    minimumMonthlyRupees: '99.00',
    annualDiscountPercent: '10.00',
    trialDurationDays: '030',
    priceLockMonths: '012',
  };
  assert.equal(isDraftFormDirty(reformattedForm, baselineForm), false);
  assert.equal(
    toUpdateDraftPayload(1, validateDraftFormValues(reformattedForm).payload!, serverRev1),
    null
  );

  // Semantic value change or invalid input IS dirty
  assert.equal(
    isDraftFormDirty({ ...baselineForm, minimumMonthlyRupees: '99.50' }, baselineForm),
    true
  );
  assert.equal(
    isDraftFormDirty({ ...baselineForm, minimumMonthlyRupees: 'abc' }, baselineForm),
    true
  );
  assert.equal(
    isDraftFormDirty({ ...baselineForm, priceLockMonths: '' }, baselineForm),
    true
  );

  // Formatting-only local edit is not falsely flagged as conflict when server updates minimumMonthlyPaise
  const serverRev2 = makeDetails({ revision: 2, minimumMonthlyPaise: 12900 });
  const merged = mergeLatestDraftPreservingEdits({
    currentForm: reformattedForm,
    baselineForm,
    latestServerVersion: serverRev2,
  });
  assert.equal(merged.mergedForm.minimumMonthlyRupees, '129');
  assert.deepEqual(merged.conflictingFields, []);
  assert.deepEqual(merged.preservedFields, []);
});
