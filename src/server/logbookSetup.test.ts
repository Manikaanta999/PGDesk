import assert from 'node:assert/strict';
import { test } from 'node:test';
import { logbookSetupSchema } from '../lib/validation.ts';
import {
  isLogbookAutomationActive,
  requiresExistingRecordReview,
  reviewLogbookSetup,
} from './logbookSetupPolicy.ts';

test('new and pre-migration properties remain inactive until owner activation is recorded', () => {
  assert.equal(
    isLogbookAutomationActive({
      automationEnabled: false,
      logbookActivatedAt: null,
      logbookActivatedByUserId: null,
    }),
    false
  );
  assert.equal(
    isLogbookAutomationActive({
      automationEnabled: true,
      logbookActivatedAt: null,
      logbookActivatedByUserId: null,
    }),
    false
  );
  assert.equal(
    isLogbookAutomationActive({
      automationEnabled: true,
      logbookActivatedAt: new Date('2026-11-25T00:00:00.000Z'),
      logbookActivatedByUserId: null,
    }),
    false
  );
  assert.equal(
    isLogbookAutomationActive({
      automationEnabled: true,
      logbookActivatedAt: null,
      logbookActivatedByUserId: 7,
    }),
    false
  );
  assert.equal(
    isLogbookAutomationActive({
      automationEnabled: false,
      logbookActivatedAt: null,
      logbookActivatedByUserId: null,
    }),
    false
  );
  assert.equal(
    isLogbookAutomationActive({
      automationEnabled: true,
      logbookActivatedAt: new Date('2026-11-25T00:00:00.000Z'),
      logbookActivatedByUserId: 7,
    }),
    true
  );
});

test('an existing property with historical invoices requires ledger adoption review', () => {
  assert.equal(
    requiresExistingRecordReview({ tenantCount: 0, invoiceCount: 1, paymentCount: 0 }),
    true
  );
  assert.equal(
    requiresExistingRecordReview({ tenantCount: 0, invoiceCount: 0, paymentCount: 0 }),
    false
  );

  const adoption = logbookSetupSchema.safeParse({
    mode: 'ADOPT_EXISTING',
    tenants: [],
    payments: [],
    confirmation: true,
  });
  assert.equal(adoption.success, true);
  assert.equal(
    logbookSetupSchema.safeParse({
      mode: 'ADOPT_EXISTING',
      tenants: parseSetup().tenants,
      payments: [],
    }).success,
    false
  );
});

const bed = {
  id: 1,
  floorNumber: 1,
  roomNumber: '101',
  bedLabel: 'Bed 1',
  status: 'VACANT' as const,
  hasActiveTenant: false,
};

function parseSetup(overrides: Record<string, unknown> = {}) {
  return logbookSetupSchema.parse({
    tenants: [
      {
        key: 'resident-1',
        name: 'Existing Resident',
        phone: '9876543210',
        email: '',
        roomNumber: '101',
        bedLabel: 'Bed 1',
        joinDate: '2025-01-01',
        monthlyRent: 18000,
        dueDate: '2025-10-05',
        openingBalance: 1200,
      },
    ],
    payments: [
      {
        tenantKey: 'resident-1',
        amount: 500,
        paidAt: '2025-09-01',
        method: 'UNKNOWN',
        reference: '',
      },
    ],
    ...overrides,
  });
}

test('logbook review keeps the opening balance distinct from historical payments', () => {
  const review = reviewLogbookSetup(parseSetup(), [bed], [], '2026-11-25');

  assert.deepEqual(review.issues, []);
  assert.deepEqual(review.summary, {
    tenants: 1,
    occupiedBeds: 1,
    outstandingRent: 1200,
    historicalPayments: 500,
  });
});

test('logbook review requires usable resident contact and an opening-balance due date', () => {
  const input = parseSetup({
    tenants: [
      {
        key: 'resident-1',
        name: 'Existing Resident',
        phone: '',
        email: '',
        roomNumber: '101',
        bedLabel: 'Bed 1',
        joinDate: '2025-01-01',
        monthlyRent: 18000,
        dueDate: '',
        openingBalance: 1200,
      },
    ],
    payments: [],
  });
  const review = reviewLogbookSetup(input, [bed], [], '2026-11-25');

  assert.ok(review.issues.some((issue) => issue.message.includes('valid phone number or email')));
  assert.ok(review.issues.some((issue) => issue.field === 'dueDate'));
});

test('logbook review flags duplicate contacts, duplicate beds, missing balances dates and inconsistent payment rows', () => {
  const input = parseSetup({
    tenants: [
      {
        key: 'resident-1',
        name: 'Existing Resident',
        phone: '9876543210',
        email: '',
        roomNumber: '101',
        bedLabel: 'Bed 1',
        joinDate: '2025-01-01',
        monthlyRent: 18000,
        dueDate: '',
        openingBalance: 1200,
      },
      {
        key: 'resident-2',
        name: 'Another Resident',
        phone: '9876543210',
        email: '',
        roomNumber: '101',
        bedLabel: 'Bed 1',
        joinDate: '2025-01-01',
        monthlyRent: 18000,
        dueDate: '',
        openingBalance: 0,
      },
    ],
    payments: [
      {
        tenantKey: 'not-imported',
        amount: 500,
        paidAt: '2025-09-01',
        method: 'UNKNOWN',
        reference: '',
      },
    ],
  });
  const review = reviewLogbookSetup(input, [bed], [], '2026-11-25');
  const messages = review.issues.map((issue) => issue.message.toLowerCase());

  assert.ok(messages.some((message) => message.includes('duplicated')));
  assert.ok(messages.some((message) => message.includes('more than one')));
  assert.ok(messages.some((message) => message.includes('due date is required')));
  assert.ok(messages.some((message) => message.includes('not in this import')));
});

test('logbook review rejects occupied and unknown bed assignments and invalid historical dates', () => {
  const occupiedReview = reviewLogbookSetup(
    parseSetup({ payments: [] }),
    [{ ...bed, status: 'OCCUPIED' }],
    [],
    '2026-11-25'
  );
  assert.ok(occupiedReview.issues.some((issue) => issue.message.includes('not available')));

  const input = parseSetup({
    tenants: [
      {
        key: 'resident-1',
        name: 'Existing Resident',
        phone: '9876543210',
        roomNumber: '404',
        bedLabel: 'Bed 9',
        joinDate: '2026-12-01',
        monthlyRent: 18000,
        dueDate: '',
        openingBalance: 0,
      },
    ],
    payments: [
      {
        tenantKey: 'resident-1',
        amount: 500,
        paidAt: '2026-12-02',
        method: 'UNKNOWN',
        reference: '',
      },
    ],
  });
  const review = reviewLogbookSetup(
    input,
    [{ ...bed, status: 'OCCUPIED' }],
    [],
    '2026-11-25'
  );
  const messages = review.issues.map((issue) => issue.message.toLowerCase());

  assert.ok(messages.some((message) => message.includes('do not exist')));
  assert.ok(messages.some((message) => message.includes('not in the future')));
  assert.ok(messages.some((message) => message.includes('historical payment date')));
});

test('logbook review disambiguates repeated room numbers with a floor number', () => {
  const secondFloorBed = { ...bed, id: 2, floorNumber: 2 };
  const withoutFloor = reviewLogbookSetup(parseSetup({ payments: [] }), [bed, secondFloorBed], [], '2026-11-25');
  assert.ok(withoutFloor.issues.some((issue) => issue.message.includes('multiple floors')));

  const withFloor = reviewLogbookSetup(
    parseSetup({
      tenants: [
        {
          key: 'resident-1',
          name: 'Existing Resident',
          phone: '9876543210',
          roomNumber: '101',
          bedLabel: 'Bed 1',
          floorNumber: 2,
          joinDate: '2025-01-01',
          monthlyRent: 18000,
          dueDate: '',
          openingBalance: 0,
        },
      ],
      payments: [],
    }),
    [bed, secondFloorBed],
    [],
    '2026-11-25'
  );
  assert.deepEqual(withFloor.issues, []);
});
