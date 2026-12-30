import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHostelSetupChecklist,
  getOverviewUiCopy,
  resolvePgAssistantResponse,
  summarizeListingReadiness,
} from './overviewAssistant.ts';

test('getOverviewUiCopy provides concise EN/TE icon-first strings', () => {
  const en = getOverviewUiCopy('en');
  const te = getOverviewUiCopy('te');
  assert.equal(en.addStudentBtn, '+ Student');
  assert.equal(en.recordRentBtn, '₹ Rent');
  assert.equal(en.pilotFreeChip, '★ Pilot Free');
  assert.equal(en.setupPill(0, 17), 'Setup: 0/17 beds → Logbook');
  assert.ok(te.addStudentBtn.includes('విద్యార్థి'));
  assert.ok(te.setupPill(0, 17).includes('లాగ్‌బుక్'));
});

test('buildHostelSetupChecklist flags incomplete steps when studentsCount === 0', () => {
  const readiness = summarizeListingReadiness({
    isPublic: true,
    photos: [],
    latitude: null,
    longitude: null,
  });
  const checklist = buildHostelSetupChecklist({
    totalBeds: 17,
    studentsCount: 0,
    primaryPropertyId: 223,
    readiness,
  });

  assert.equal(checklist.completedCount, 1);
  assert.equal(checklist.totalCount, 3);
  assert.equal(checklist.steps[0].completed, true);
  assert.equal(checklist.steps[1].completed, false);
  assert.equal(checklist.steps[1].to, '/dashboard/properties/223/logbook');
  assert.equal(checklist.steps[2].completed, false);
  assert.equal(checklist.steps[2].to, '/dashboard/properties?edit=223');
});

test('resolvePgAssistantResponse returns live answers for unpaid, whatsapp, and leads', () => {
  const readiness = summarizeListingReadiness({
    isPublic: true,
    photos: ['/api/files/10'],
    latitude: null,
    longitude: null,
  });

  const unpaid = resolvePgAssistantResponse({
    promptId: 'unpaid',
    studentsCount: 2,
    unpaidItems: [
      { tenantName: 'Ravi Kumar', roomNumber: '101', balanceDue: 6000, periodLabel: 'Dec 2026' },
    ],
    newLeads: 0,
    readiness,
    primaryPropertyId: 223,
    primaryPropertyName: 'Sri Sai PG',
  });
  assert.ok(unpaid.summary.includes('₹6,000'));
  assert.ok(unpaid.bullets[0].includes('Ravi Kumar'));

  const whatsapp = resolvePgAssistantResponse({
    promptId: 'whatsapp',
    studentsCount: 2,
    unpaidItems: [
      { tenantName: 'Ravi Kumar', roomNumber: '101', balanceDue: 6000, periodLabel: 'Dec 2026' },
    ],
    newLeads: 0,
    readiness,
    primaryPropertyId: 223,
    primaryPropertyName: 'Sri Sai PG',
    upiId: 'srisai@upi',
  });
  assert.ok(whatsapp.draftText?.includes('Ravi Kumar'));
  assert.ok(whatsapp.draftText?.includes('srisai@upi'));

  const leads = resolvePgAssistantResponse({
    promptId: 'leads',
    studentsCount: 0,
    unpaidItems: [],
    newLeads: 0,
    readiness,
    primaryPropertyId: 223,
  });
  assert.ok(leads.summary.includes('/4'));
  assert.ok(leads.actions.some((a) => a.to === '/hostels'));
});
