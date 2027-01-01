import type { LanguageCode } from './i18n';
import { computePublicListingReadiness, splitPropertyMedia, type PublicListingReadiness } from './propertyMedia';

export interface OverviewUiCopy {
  mobileTitle: string;
  students: string;
  free: string;
  due: string;
  issues: string;
  addStudentBtn: string;
  recordRentBtn: string;
  setupPill: (occupied: number, total: number) => string;
  allClearPill: string;
  pendingPill: (count: number) => string;
  pilotFreeChip: string;
  manageAlertsBtn: string;
  inLabel: string;
  outLabel: string;
  netLabel: string;
  expensesLink: string;
  reportsLink: string;
  listingOn: string;
  listingOff: string;
  photosBtn: string;
  leadsBtn: (count: number) => string;
  directoryBtn: string;
  notificationsTitle: string;
  noNewAlerts: string;
  viewAllAlerts: string;
  markReadBtn: string;
  quickPayBtn: string;
  assistantLabel: string;
  promptUnpaid: string;
  promptWhatsapp: string;
  promptLeads: (leads: number) => string;
  bellAriaLabel: (unreadCount: number) => string;
  sheetTabAll: string;
  sheetTabRent: string;
  sheetTabLeads: string;
  sheetTabIssues: string;
  markAllReadBtn: string;
  openActionBtn: string;
  resolveActionBtn: string;
  payResolveBtn: string;
  resolvedDoneTag: string;
  emptyTabAlerts: string;
  setupPendingPill: (occupied: number, total: number) => string;
  rentOverduePill: (count: number) => string;
  upiReviewPill: (count: number) => string;
  newLeadsPill: (count: number) => string;
  openIssuesPill: (count: number) => string;
  inboxAlertPill: string;
}

const OVERVIEW_COPY: Record<LanguageCode, OverviewUiCopy> = {
  en: {
    mobileTitle: 'Home',
    students: 'Students',
    free: 'Free',
    due: 'Due',
    issues: 'Issues',
    addStudentBtn: '+ Student',
    recordRentBtn: 'Record Rent',
    setupPill: (occupied, total) => `Setup: ${occupied}/${total} beds → Add Residents`,
    allClearPill: 'All clear',
    pendingPill: (count) => `${count} pending`,
    pilotFreeChip: '★ Pilot Free',
    manageAlertsBtn: 'Manage',
    inLabel: 'In',
    outLabel: 'Out',
    netLabel: 'Net',
    expensesLink: 'Expenses',
    reportsLink: 'Reports',
    listingOn: 'Listing ON',
    listingOff: 'Listing OFF',
    photosBtn: 'Photos',
    leadsBtn: (count) => `Leads ${count}`,
    directoryBtn: 'Directory',
    notificationsTitle: 'Notifications',
    noNewAlerts: 'All caught up — 0 new alerts',
    viewAllAlerts: 'Inbox',
    markReadBtn: 'Done',
    quickPayBtn: 'Pay',
    assistantLabel: 'PG Assistant',
    promptUnpaid: 'Who owes?',
    promptWhatsapp: 'WhatsApp draft',
    promptLeads: (leads) => `Why ${leads} leads?`,
    bellAriaLabel: (count) => (count > 0 ? `Notifications (${count} unread)` : 'Notifications'),
    sheetTabAll: 'All',
    sheetTabRent: 'Rent',
    sheetTabLeads: 'Leads',
    sheetTabIssues: 'Issues',
    markAllReadBtn: 'Mark all read',
    openActionBtn: 'Open',
    resolveActionBtn: 'Resolve',
    payResolveBtn: 'Pay',
    resolvedDoneTag: 'Read',
    emptyTabAlerts: 'Nothing pending here right now.',
    setupPendingPill: (occupied, total) => `Setup ${occupied}/${total} pending`,
    rentOverduePill: (count) => `${count} rent due`,
    upiReviewPill: (count) => `${count} UPI verify`,
    newLeadsPill: (count) => `${count} new lead${count === 1 ? '' : 's'}`,
    openIssuesPill: (count) => `${count} issue${count === 1 ? '' : 's'}`,
    inboxAlertPill: 'New alert',
  },
  te: {
    mobileTitle: 'హోమ్',
    students: 'విద్యార్థులు',
    free: 'ఖాళీ',
    due: 'బాకీ',
    issues: 'సమస్యలు',
    addStudentBtn: '+ విద్యార్థి',
    recordRentBtn: 'అద్దె నమోదు',
    setupPill: (occupied, total) => `సెటప్: ${occupied}/${total} బెడ్లు → నివాసులను చేర్చండి`,
    allClearPill: 'అన్నీ సిద్ధం',
    pendingPill: (count) => `${count} పెండింగ్`,
    pilotFreeChip: '★ పైలట్ ఫ్రీ',
    manageAlertsBtn: 'అన్నీ చూడు',
    inLabel: 'వచ్చింది',
    outLabel: 'ఖర్చు',
    netLabel: 'మిగులు',
    expensesLink: 'ఖర్చులు',
    reportsLink: 'నివేదిక',
    listingOn: 'లిస్టింగ్ ON',
    listingOff: 'లిస్టింగ్ OFF',
    photosBtn: 'ఫోటోలు',
    leadsBtn: (count) => `లీడ్స్ ${count}`,
    directoryBtn: 'డైరెక్టరీ',
    notificationsTitle: 'నోటిఫికేషన్లు',
    noNewAlerts: 'కొత్త అలర్ట్లు ఏవీ లేవు',
    viewAllAlerts: 'ఇన్‌బాక్స్',
    markReadBtn: 'సరే',
    quickPayBtn: 'చెల్లించు',
    assistantLabel: 'PG అసిస్టెంట్',
    promptUnpaid: 'ఎవరు బాకీ?',
    promptWhatsapp: 'WhatsApp మెసేజ్',
    promptLeads: (leads) => `${leads} లీడ్స్ ఎందుకు?`,
    bellAriaLabel: (count) => (count > 0 ? `నోటిఫికేషన్లు (${count} కొత్తవి)` : 'నోటిఫికేషన్లు'),
    sheetTabAll: 'అన్నీ',
    sheetTabRent: 'అద్దె',
    sheetTabLeads: 'లీడ్స్',
    sheetTabIssues: 'సమస్యలు',
    markAllReadBtn: 'అన్నీ చదివినట్లు',
    openActionBtn: 'తెరువు',
    resolveActionBtn: 'పూర్తి',
    payResolveBtn: '₹ చెల్లించు',
    resolvedDoneTag: 'చదివారు',
    emptyTabAlerts: 'ఇక్కడ పెండింగ్ ఏమీ లేదు.',
    setupPendingPill: (occupied, total) => `సెటప్ ${occupied}/${total} పెండింగ్`,
    rentOverduePill: (count) => `${count} అద్దె బాకీ`,
    upiReviewPill: (count) => `${count} UPI పరిశీలన`,
    newLeadsPill: (count) => `${count} కొత్త లీడ్స్`,
    openIssuesPill: (count) => `${count} సమస్యలు`,
    inboxAlertPill: 'కొత్త అలర్ట్',
  },
};

export function getOverviewUiCopy(lang: LanguageCode): OverviewUiCopy {
  return OVERVIEW_COPY[lang] ?? OVERVIEW_COPY.en;
}

export type PgAssistantPromptId = 'unpaid' | 'whatsapp' | 'leads';

export interface SetupChecklistStep {
  id: 'rooms' | 'students' | 'listing';
  title: string;
  subtitle: string;
  completed: boolean;
  to: string;
  ctaLabel: string;
}

export interface AssistantActionLink {
  label: string;
  to: string;
  external?: boolean;
  primary?: boolean;
}

export interface PgAssistantResponse {
  promptId: PgAssistantPromptId;
  title: string;
  summary: string;
  bullets: string[];
  draftText?: string;
  actions: AssistantActionLink[];
}

export function buildHostelSetupChecklist(params: {
  totalBeds: number;
  studentsCount: number;
  primaryPropertyId?: number;
  readiness: PublicListingReadiness;
}): {
  completedCount: number;
  totalCount: number;
  steps: SetupChecklistStep[];
} {
  const { totalBeds, studentsCount, primaryPropertyId, readiness } = params;
  const hasRooms = totalBeds > 0;
  const hasStudents = studentsCount > 0;
  const hasPhotosAndGps = readiness.hasRealPhotos && readiness.hasExactPin;

  const logbookRoute = primaryPropertyId
    ? `/dashboard/tenants?new=1&propertyId=${primaryPropertyId}`
    : '/dashboard/tenants?new=1';
  const editMediaRoute = primaryPropertyId
    ? `/dashboard/properties?edit=${primaryPropertyId}`
    : '/dashboard/properties?editPublic=1';

  const steps: SetupChecklistStep[] = [
    {
      id: 'rooms',
      title: 'Add Rooms & Beds',
      subtitle: hasRooms
        ? `${totalBeds} beds mapped and ready`
        : 'Map your floors, room rents, and beds first',
      completed: hasRooms,
      to: '/dashboard/properties?tab=rooms',
      ctaLabel: hasRooms ? 'View Rooms' : 'Add Rooms',
    },
    {
      id: 'students',
      title: 'Add Residents & Past Dues',
      subtitle: hasStudents
        ? `${studentsCount} active residents mapped`
        : 'Quickly add staying residents with current & past-month dues',
      completed: hasStudents,
      to: logbookRoute,
      ctaLabel: hasStudents ? 'View Residents' : 'Add Resident',
    },
    {
      id: 'listing',
      title: 'Upload Photos & GPS',
      subtitle: hasPhotosAndGps
        ? 'Real photos & exact GPS pin live for Near-Me search'
        : 'Missing real photos or exact GPS pin for student enquiries',
      completed: hasPhotosAndGps,
      to: editMediaRoute,
      ctaLabel: hasPhotosAndGps ? 'Edit Media' : 'Add Photos & GPS',
    },
  ];

  return {
    completedCount: steps.filter((s) => s.completed).length,
    totalCount: steps.length,
    steps,
  };
}

export function resolvePgAssistantResponse(params: {
  promptId: PgAssistantPromptId;
  studentsCount: number;
  unpaidItems: ReadonlyArray<{
    tenantName: string;
    roomNumber?: string;
    balanceDue: number;
    periodLabel: string;
  }>;
  newLeads: number;
  readiness: PublicListingReadiness;
  primaryPropertyId?: number;
  primaryPropertyName?: string;
  upiId?: string | null;
}): PgAssistantResponse {
  const {
    promptId,
    studentsCount,
    unpaidItems,
    newLeads,
    readiness,
    primaryPropertyId,
    primaryPropertyName,
    upiId,
  } = params;

  const editMediaRoute = primaryPropertyId
    ? `/dashboard/properties?edit=${primaryPropertyId}`
    : '/dashboard/properties?editPublic=1';
  const logbookRoute = primaryPropertyId
    ? `/dashboard/tenants?new=1&propertyId=${primaryPropertyId}`
    : '/dashboard/tenants?new=1';

  if (promptId === 'unpaid') {
    if (studentsCount === 0) {
      return {
        promptId,
        title: "Who hasn't paid?",
        summary: 'No students are assigned yet, so there are ₹0 pending dues right now.',
        bullets: [
          'Add your staying or new students first so monthly rent & past dues tracking begins automatically.',
        ],
        actions: [
          { label: 'Add Staying Residents', to: logbookRoute, primary: true },
          { label: 'Add Student', to: '/dashboard/tenants?new=1' },
        ],
      };
    }
    if (unpaidItems.length === 0) {
      return {
        promptId,
        title: "Who hasn't paid?",
        summary: 'All active bills are currently settled — 0 pending rent dues.',
        bullets: ['Every student invoice for this period is paid in full.'],
        actions: [{ label: 'Open Rent Overview', to: '/dashboard/billing' }],
      };
    }
    const totalPending = unpaidItems.reduce((sum, item) => sum + item.balanceDue, 0);
    const displayed = (unpaidItems ?? []).slice(0, 5).map(
      (u) =>
        `${u.tenantName}${u.roomNumber ? ` (Room ${u.roomNumber})` : ''} — ₹${u.balanceDue.toLocaleString('en-IN')} (${u.periodLabel})`
    );
    if (unpaidItems.length > 5) {
      displayed.push(`+ ${unpaidItems.length - 5} more in Rent Overview`);
    }
    return {
      promptId,
      title: "Who hasn't paid?",
      summary: `${unpaidItems.length} student${unpaidItems.length === 1 ? '' : 's'} owe ₹${totalPending.toLocaleString('en-IN')} in total.`,
      bullets: displayed,
      actions: [
        { label: 'Collect Pending Rent', to: '/dashboard/billing', primary: true },
      ],
    };
  }

  if (promptId === 'whatsapp') {
    const sample = unpaidItems?.[0];
    const hostel = primaryPropertyName || 'our hostel';
    const upiLine = upiId ? ` via UPI (${upiId})` : ' via UPI / Cash';
    const draftText = sample
      ? `Namaste ${sample.tenantName}, gentle reminder for ${sample.periodLabel} hostel rent of ₹${sample.balanceDue.toLocaleString('en-IN')}${sample.roomNumber ? ` (Room ${sample.roomNumber})` : ''} at ${hostel}. Please pay${upiLine} and share screenshot. Thank you!`
      : `Namaste, friendly reminder to please clear this month's hostel rent for ${hostel}${upiLine}. Thank you!`;

    return {
      promptId,
      title: 'Draft WhatsApp reminder',
      summary: sample
        ? `Ready-to-send reminder for ${sample.tenantName} (₹${sample.balanceDue.toLocaleString('en-IN')} pending).`
        : 'Copy this clean rent reminder template to share with tenants on WhatsApp.',
      bullets: [],
      draftText,
      actions: [
        { label: 'Open Rent & Reminders', to: '/dashboard/billing', primary: true },
      ],
    };
  }

  // promptId === 'leads'
  const missing: string[] = [];
  if (!readiness.isPublic) missing.push('Public directory toggle is OFF');
  if (!readiness.hasRealPhotos) missing.push('Real hostel photos (0 uploaded)');
  if (!readiness.hasVideo) missing.push('Walkthrough video / Reel missing');
  if (!readiness.hasExactPin) missing.push('Exact Near-Me GPS pin missing');

  const summary =
    missing.length > 0
      ? `Listing readiness is ${readiness.readyScore}/4 (${newLeads} student leads). Students rank PGs with real photos and exact pins much higher.`
      : `Your listing scores 4/4 with ${newLeads} recent leads. Keep your room bed availability updated for top Near-Me placement.`;

  return {
    promptId,
    title: 'Why 0 leads?',
    summary,
    bullets: missing.length > 0 ? missing : ['All key media and GPS trust signals are live!'],
    actions: [
      { label: 'Edit Listing & Media', to: editMediaRoute, primary: true },
      { label: 'Near-Me Directory', to: '/hostels', external: true },
    ],
  };
}

export function summarizeListingReadiness(
  property?: {
    isPublic?: boolean;
    photos?: readonly string[] | null;
    videos?: readonly string[] | null;
    latitude?: number | null;
    longitude?: number | null;
  } | null
): PublicListingReadiness {
  if (!property) {
    return computePublicListingReadiness({});
  }
  const split = Array.isArray(property.videos)
    ? { photos: property.photos ?? [], videos: property.videos }
    : splitPropertyMedia(Array.isArray(property.photos) ? property.photos : []);
  return computePublicListingReadiness({
    isPublic: property.isPublic,
    photos: split.photos,
    videos: split.videos,
    latitude: property.latitude,
    longitude: property.longitude,
  });
}

export type OverviewNotificationTab = 'all' | 'rent' | 'leads' | 'issues';
export type OverviewNotificationCategory = 'rent' | 'leads' | 'issues';

export interface OverviewNotificationItem {
  id: string;
  category: OverviewNotificationCategory;
  kind: 'upi' | 'rent_due' | 'lead' | 'complaint' | 'maintenance' | 'move_out' | 'setup' | 'inbox';
  tone: 'rose' | 'amber' | 'emerald' | 'cyan';
  title: string;
  subtitle: string;
  pillLabel: string;
  unread: boolean;
  openTo: string;
  resolveKind: 'record_pay' | 'complaint_resolve' | 'lead_contacted' | 'inbox_read' | 'link';
  invoiceId?: number;
  complaintId?: number;
  enquiryId?: number;
  inboxId?: number;
}

export interface BuildOverviewNotificationsInput {
  copy: OverviewUiCopy;
  hasZeroStudents: boolean;
  occupiedBeds: number;
  totalBeds: number;
  logbookRoute: string;
  editMediaRoute: string;
  pendingUpiApprovals: number;
  unpaidInvoices: ReadonlyArray<{
    invoiceId: number;
    tenantName: string;
    roomNumber?: string;
    balanceDue: number;
    periodLabel: string;
  }>;
  unresolvedComplaints: ReadonlyArray<{
    id: number;
    title: string;
    tenantName: string;
    priority: string;
    status: string;
  }>;
  newEnquiries: ReadonlyArray<{
    id: number;
    name: string;
    propertyName: string;
    sharingPreference?: string;
  }>;
  maintenanceBeds: ReadonlyArray<{
    bedId: number;
    bedLabel: string;
    roomNumber: string;
  }>;
  upcomingMoveOuts: ReadonlyArray<{
    id: number;
    name: string;
    leaveDate: string | null;
  }>;
  inboxAlerts: ReadonlyArray<{
    id: number;
    type: string;
    title: string;
    body: string;
    status: 'UNREAD' | 'READ';
    linkUrl: string | null;
    createdAt: string;
  }>;
  acknowledgedIds?: ReadonlySet<string>;
}

export function classifyInboxNotificationCategory(params: {
  type?: string;
  title?: string;
  linkUrl?: string | null;
}): OverviewNotificationCategory {
  const haystack = `${params.type || ''} ${params.title || ''} ${params.linkUrl || ''}`.toLowerCase();
  if (haystack.includes('lead') || haystack.includes('enquir')) return 'leads';
  if (haystack.includes('rent') || haystack.includes('bill') || haystack.includes('upi') || haystack.includes('pay')) {
    return 'rent';
  }
  return 'issues';
}

export function buildOverviewNotifications(
  input: BuildOverviewNotificationsInput
): OverviewNotificationItem[] {
  const { copy, acknowledgedIds } = input;
  const isUnread = (id: string, defaultUnread: boolean) =>
    defaultUnread && !(acknowledgedIds?.has(id) ?? false);

  const items: OverviewNotificationItem[] = [];

  if (input.pendingUpiApprovals > 0) {
    const id = 'upi-approvals';
    items.push({
      id,
      category: 'rent',
      kind: 'upi',
      tone: 'amber',
      title: `${input.pendingUpiApprovals} UPI proof${input.pendingUpiApprovals === 1 ? '' : 's'} to verify`,
      subtitle: 'Tap Open to approve student rent receipts',
      pillLabel: copy.upiReviewPill(input.pendingUpiApprovals),
      unread: isUnread(id, true),
      openTo: '/dashboard/billing',
      resolveKind: 'link',
    });
  }

  for (const inv of input.unpaidInvoices.slice(0, 50)) {
    const id = `rent-${inv.invoiceId}`;
    items.push({
      id,
      category: 'rent',
      kind: 'rent_due',
      tone: 'rose',
      title: `${inv.tenantName} · ₹${inv.balanceDue.toLocaleString('en-IN')}`,
      subtitle: `${inv.roomNumber ? `Room ${inv.roomNumber} · ` : ''}${inv.periodLabel}`,
      pillLabel: copy.rentOverduePill(input.unpaidInvoices.length),
      unread: isUnread(id, true),
      openTo: '/dashboard/billing',
      resolveKind: 'record_pay',
      invoiceId: inv.invoiceId,
    });
  }

  for (const eq of input.newEnquiries.slice(0, 50)) {
    const id = `lead-${eq.id}`;
    items.push({
      id,
      category: 'leads',
      kind: 'lead',
      tone: 'emerald',
      title: `${eq.name} · ${eq.propertyName}`,
      subtitle: eq.sharingPreference ? `Enquiry (${eq.sharingPreference})` : 'New room enquiry',
      pillLabel: copy.newLeadsPill(input.newEnquiries.length),
      unread: isUnread(id, true),
      openTo: '/dashboard/leads',
      resolveKind: 'lead_contacted',
      enquiryId: eq.id,
    });
  }

  for (const comp of input.unresolvedComplaints.slice(0, 50)) {
    const id = `complaint-${comp.id}`;
    items.push({
      id,
      category: 'issues',
      kind: 'complaint',
      tone: 'amber',
      title: comp.title,
      subtitle: `${comp.tenantName} · ${comp.priority}`,
      pillLabel: copy.openIssuesPill(input.unresolvedComplaints.length),
      unread: isUnread(id, true),
      openTo: `/dashboard/complaints?status=${comp.status}&id=${comp.id}`,
      resolveKind: 'complaint_resolve',
      complaintId: comp.id,
    });
  }

  for (const bed of input.maintenanceBeds.slice(0, 20)) {
    const id = `maint-${bed.bedId}`;
    items.push({
      id,
      category: 'issues',
      kind: 'maintenance',
      tone: 'rose',
      title: `Room ${bed.roomNumber} · ${bed.bedLabel}`,
      subtitle: 'Bed under maintenance',
      pillLabel: copy.openIssuesPill(input.unresolvedComplaints.length + input.maintenanceBeds.length),
      unread: isUnread(id, true),
      openTo: '/dashboard/properties?tab=rooms',
      resolveKind: 'link',
    });
  }

  for (const exit of input.upcomingMoveOuts.slice(0, 20)) {
    const id = `moveout-${exit.id}`;
    items.push({
      id,
      category: 'issues',
      kind: 'move_out',
      tone: 'amber',
      title: `${exit.name} · Notice`,
      subtitle: exit.leaveDate ? `Leaving ${exit.leaveDate.slice(0, 10)}` : 'Upcoming move-out settlement',
      pillLabel: `${input.upcomingMoveOuts.length} exit notice`,
      unread: isUnread(id, true),
      openTo: `/dashboard/tenants/${exit.id}`,
      resolveKind: 'link',
    });
  }

  for (const row of input.inboxAlerts.slice(0, 12)) {
    const id = `inbox-${row.id}`;
    const cat = classifyInboxNotificationCategory(row);
    items.push({
      id,
      category: cat,
      kind: 'inbox',
      tone: 'cyan',
      title: row.title,
      subtitle: row.body,
      pillLabel: row.title.length > 26 ? `${row.title.slice(0, 24)}…` : row.title || copy.inboxAlertPill,
      unread: isUnread(id, row.status === 'UNREAD'),
      openTo: row.linkUrl || '/dashboard/inbox',
      resolveKind: 'inbox_read',
      inboxId: row.id,
    });
  }

  if (input.hasZeroStudents) {
    const id = 'setup-pending';
    items.push({
      id,
      category: 'issues',
      kind: 'setup',
      tone: 'amber',
      title: copy.setupPendingPill(input.occupiedBeds, input.totalBeds),
      subtitle: 'Add staying residents or upload listing photos & GPS',
      pillLabel: copy.setupPendingPill(input.occupiedBeds, input.totalBeds),
      unread: isUnread(id, true),
      openTo: input.logbookRoute,
      resolveKind: 'link',
    });
  }

  return items;
}

export function selectAlertStripPills(
  items: ReadonlyArray<OverviewNotificationItem>,
  limit = 2
): OverviewNotificationItem[] {
  const seenKeys = new Set<string>();
  const picked: OverviewNotificationItem[] = [];

  for (const item of items) {
    if (!item.unread && item.kind === 'inbox') continue;
    const dedupeKey = item.kind === 'inbox' ? `inbox-${item.id}` : item.kind;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    picked.push(item);
    if (picked.length >= limit) break;
  }

  return picked;
}

export function computeDockBadges(params: {
  upcomingMoveOutsCount: number;
  unpaidInvoicesCount: number;
  pendingUpiApprovals: number;
  openComplaints: number;
  newLeads: number;
  unreadInboxCount: number;
}): { students: number; rent: number; more: number } {
  return {
    students: params.upcomingMoveOutsCount,
    rent: params.unpaidInvoicesCount + params.pendingUpiApprovals,
    more: params.openComplaints + params.newLeads + params.unreadInboxCount,
  };
}
