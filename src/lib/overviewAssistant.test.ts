import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHostelSetupChecklist,
  buildOverviewNotifications,
  computeDockBadges,
  getOverviewUiCopy,
  resolvePgAssistantResponse,
  selectAlertStripPills,
  summarizeListingReadiness,
} from './overviewAssistant.ts';

test('getOverviewUiCopy provides concise EN/TE icon-first strings', () => {
  const en = getOverviewUiCopy('en');
  const te = getOverviewUiCopy('te');
  assert.equal(en.addStudentBtn, '+ Student');
  assert.equal(en.recordRentBtn, 'Record Rent');
  assert.equal(en.pilotFreeChip, '★ Pilot Free');
  assert.equal(en.setupPill(0, 17), 'Setup: 0/17 beds → Add Residents');
  assert.ok(te.addStudentBtn.includes('విద్యార్థి'));
  assert.ok(te.setupPill(0, 17).includes('నివాసులను చేర్చండి'));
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
  assert.equal(checklist.steps[1].to, '/dashboard/tenants?new=1&propertyId=223');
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

test('buildOverviewNotifications, selectAlertStripPills, and computeDockBadges categorize and cap alerts', () => {
  const en = getOverviewUiCopy('en');
  const te = getOverviewUiCopy('te');
  assert.equal(en.sheetTabAll, 'All');
  assert.equal(te.sheetTabRent, 'అద్దె');

  const items = buildOverviewNotifications({
    copy: en,
    hasZeroStudents: true,
    occupiedBeds: 0,
    totalBeds: 17,
    logbookRoute: '/dashboard/properties/223/logbook',
    editMediaRoute: '/dashboard/properties?edit=223',
    pendingUpiApprovals: 1,
    unpaidInvoices: [
      { invoiceId: 11, tenantName: 'Ravi', roomNumber: '101', balanceDue: 6000, periodLabel: 'Dec 2026' },
      { invoiceId: 12, tenantName: 'Sita', roomNumber: '102', balanceDue: 5500, periodLabel: 'Dec 2026' },
    ],
    unresolvedComplaints: [
      { id: 31, title: 'Fan repair', tenantName: 'Ravi', priority: 'HIGH', status: 'OPEN' },
    ],
    newEnquiries: [
      { id: 41, name: 'Kiran', propertyName: 'Sri Sai PG', sharingPreference: '2-Share' },
    ],
    maintenanceBeds: [],
    upcomingMoveOuts: [{ id: 51, name: 'Anil', leaveDate: '2026-12-31' }],
    inboxAlerts: [
      {
        id: 91,
        type: 'LEAD',
        title: 'New student enquiry',
        body: 'Kiran asked for 2-Share',
        status: 'UNREAD',
        linkUrl: '/dashboard/leads',
        createdAt: '2026-12-30T10:00:00.000Z',
      },
    ],
  });

  assert.ok(items.some((i) => i.category === 'rent' && i.kind === 'upi'));
  assert.ok(items.some((i) => i.category === 'rent' && i.kind === 'rent_due'));
  assert.ok(items.some((i) => i.category === 'leads' && i.kind === 'lead'));
  assert.ok(items.some((i) => i.category === 'issues' && i.kind === 'complaint'));
  assert.ok(items.some((i) => i.category === 'issues' && i.kind === 'setup'));

  // Max 2 distinct pills returned for 1-line strip
  const pills = selectAlertStripPills(items, 2);
  assert.equal(pills.length, 2);
  assert.notEqual(pills[0].kind, pills[1].kind);

  // Empty when no active items and inbox is read
  const emptyItems = buildOverviewNotifications({
    copy: en,
    hasZeroStudents: false,
    occupiedBeds: 10,
    totalBeds: 17,
    logbookRoute: '/dashboard/properties/223/logbook',
    editMediaRoute: '/dashboard/properties?edit=223',
    pendingUpiApprovals: 0,
    unpaidInvoices: [],
    unresolvedComplaints: [],
    newEnquiries: [],
    maintenanceBeds: [],
    upcomingMoveOuts: [],
    inboxAlerts: [
      {
        id: 92,
        type: 'SYSTEM',
        title: 'Old alert',
        body: 'Already read',
        status: 'READ',
        linkUrl: '/dashboard',
        createdAt: '2026-12-29T10:00:00.000Z',
      },
    ],
  });
  assert.equal(selectAlertStripPills(emptyItems, 2).length, 0);

  const badges = computeDockBadges({
    upcomingMoveOutsCount: 1,
    unpaidInvoicesCount: 2,
    pendingUpiApprovals: 1,
    openComplaints: 1,
    newLeads: 1,
    unreadInboxCount: 1,
  });
  assert.deepEqual(badges, { students: 1, rent: 3, more: 3 });
});
