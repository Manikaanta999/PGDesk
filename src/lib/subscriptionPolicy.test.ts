import assert from 'node:assert/strict';
import test from 'node:test';
import { addOneCalendarMonth, isPilotOrganization, resolveSubscriptionAccess } from './subscriptionPolicy.ts';

test('one-month trial end clamps to the last day of shorter months', () => {
  assert.equal(addOneCalendarMonth(new Date('2026-01-31T12:00:00.000Z')).toISOString(), '2026-02-28T12:00:00.000Z');
  assert.equal(addOneCalendarMonth(new Date('2026-03-31T12:00:00.000Z')).toISOString(), '2026-04-30T12:00:00.000Z');
});

test('trial expiration is evaluated at the end timestamp and fails closed without an end date', () => {
  const ends = new Date('2026-05-01T00:00:00.000Z');
  const trial = {
    subscriptionStatus: 'TRIALING' as const,
    trialStartedAt: new Date('2026-04-01T00:00:00.000Z'),
    trialEndsAt: ends,
    pilotEntitlement: false,
  };
  assert.equal(resolveSubscriptionAccess(trial, new Date('2026-04-30T23:59:59.999Z')).accessAllowed, true);
  assert.deepEqual(resolveSubscriptionAccess(trial, ends), {
    status: 'EXPIRED',
    accessAllowed: false,
    trialEndsAt: ends,
  });
  assert.equal(
    resolveSubscriptionAccess({ ...trial, trialEndsAt: null }, new Date()).accessAllowed,
    false
  );
});

test('pilot access requires an explicit pilot entitlement', () => {
  const pilot = {
    subscriptionStatus: 'PILOT' as const,
    trialStartedAt: null,
    trialEndsAt: null,
    pilotEntitlement: true,
  };
  assert.equal(resolveSubscriptionAccess(pilot).accessAllowed, true);
  assert.equal(resolveSubscriptionAccess({ ...pilot, pilotEntitlement: false }).accessAllowed, false);
  assert.equal(
    resolveSubscriptionAccess({
      ...pilot,
      subscriptionStatus: 'CANCELLED',
      pilotEntitlement: false,
    }).accessAllowed,
    false
  );
});

test('suspended status is blocked and past-due access depends on graceEndsAt window', () => {
  const now = new Date('2026-11-26T12:00:00.000Z');
  assert.equal(
    resolveSubscriptionAccess(
      {
        subscriptionStatus: 'SUSPENDED',
        trialStartedAt: null,
        trialEndsAt: null,
        pilotEntitlement: false,
      },
      now
    ).accessAllowed,
    false
  );

  assert.equal(
    resolveSubscriptionAccess(
      {
        subscriptionStatus: 'PAST_DUE',
        trialStartedAt: null,
        trialEndsAt: null,
        pilotEntitlement: false,
        graceEndsAt: new Date('2026-11-27T12:00:00.000Z'),
      },
      now
    ).accessAllowed,
    true
  );

  assert.equal(
    resolveSubscriptionAccess(
      {
        subscriptionStatus: 'PAST_DUE',
        trialStartedAt: null,
        trialEndsAt: null,
        pilotEntitlement: false,
        graceEndsAt: new Date('2026-11-26T12:00:00.000Z'),
      },
      now
    ).accessAllowed,
    false
  );

  assert.equal(
    resolveSubscriptionAccess(
      {
        subscriptionStatus: 'PAST_DUE',
        trialStartedAt: null,
        trialEndsAt: null,
        pilotEntitlement: false,
        graceEndsAt: null,
      },
      now
    ).accessAllowed,
    false
  );
});

test('isPilotOrganization allows only explicitly eligible pilot accounts and excludes commercial/test/unclassified orgs', () => {
  assert.equal(
    isPilotOrganization({
      subscriptionStatus: 'PILOT',
      pilotEntitlement: true,
      commercialClassification: 'PILOT',
    }),
    true
  );
  assert.equal(
    isPilotOrganization({
      subscriptionStatus: 'PILOT',
      pilotEntitlement: true,
      commercialClassification: 'DEMO',
    }),
    true
  );
  assert.equal(
    isPilotOrganization({
      subscriptionStatus: 'PILOT',
      pilotEntitlement: false,
      commercialClassification: 'PILOT',
    }),
    false
  );
  assert.equal(
    isPilotOrganization({
      subscriptionStatus: 'PILOT',
      pilotEntitlement: true,
      commercialClassification: 'CUSTOMER',
    }),
    false
  );
  for (const classification of ['TEST', 'INTERNAL', 'UNCLASSIFIED']) {
    assert.equal(
      isPilotOrganization({
        subscriptionStatus: 'PILOT',
        pilotEntitlement: true,
        commercialClassification: classification,
      }),
      false
    );
  }
  assert.equal(
    isPilotOrganization({
      subscriptionStatus: 'TRIALING',
      pilotEntitlement: true,
      commercialClassification: 'PILOT',
    }),
    false
  );
});
