import assert from 'node:assert/strict';
import test from 'node:test';
import { assignedStandardPlatformFeePaise, isEligibleStandardCohortOrganization } from './standardCohortPolicy.ts';

test('Standard customer cohort applies permanent first-100 and later platform fees', () => {
  assert.equal(assignedStandardPlatformFeePaise(1), 5000n);
  assert.equal(assignedStandardPlatformFeePaise(100), 5000n);
  assert.equal(assignedStandardPlatformFeePaise(101), 10000n);
  assert.throws(() => assignedStandardPlatformFeePaise(0), RangeError);
});

test('only explicit non-pilot customer trial starts are cohort eligible', () => {
  const eligible = { commercialClassification: 'CUSTOMER', pilotEntitlement: false, trialStartedAt: null };
  assert.equal(isEligibleStandardCohortOrganization(eligible), true);
  assert.equal(isEligibleStandardCohortOrganization({ ...eligible, commercialClassification: 'UNCLASSIFIED' }), false);
  assert.equal(isEligibleStandardCohortOrganization({ ...eligible, commercialClassification: 'DEMO' }), false);
  assert.equal(isEligibleStandardCohortOrganization({ ...eligible, pilotEntitlement: true }), false);
  assert.equal(isEligibleStandardCohortOrganization({ ...eligible, trialStartedAt: new Date() }), false);
});
