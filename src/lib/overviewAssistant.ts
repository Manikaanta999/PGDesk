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
}

const OVERVIEW_COPY: Record<LanguageCode, OverviewUiCopy> = {
  en: {
    mobileTitle: 'Overview',
    students: 'Students',
    free: 'Free',
    due: 'Due',
    issues: 'Issues',
    addStudentBtn: '+ Student',
    recordRentBtn: '₹ Rent',
    setupPill: (occupied, total) => `Setup: ${occupied}/${total} beds → Logbook`,
    allClearPill: 'All clear',
    pendingPill: (count) => `${count} pending`,
    pilotFreeChip: '★ Pilot Free',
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
    quickPayBtn: '₹ Pay',
    assistantLabel: 'PG Assistant',
    promptUnpaid: 'Who owes?',
    promptWhatsapp: 'WhatsApp draft',
    promptLeads: (leads) => `Why ${leads} leads?`,
  },
  te: {
    mobileTitle: 'సారాంశం',
    students: 'విద్యార్థులు',
    free: 'ఖాళీ',
    due: 'బాకీ',
    issues: 'సమస్యలు',
    addStudentBtn: '+ విద్యార్థి',
    recordRentBtn: '₹ అద్దె',
    setupPill: (occupied, total) => `సెటప్: ${occupied}/${total} బెడ్లు → లాగ్‌బుక్`,
    allClearPill: 'అన్నీ సిద్ధం',
    pendingPill: (count) => `${count} పెండింగ్`,
    pilotFreeChip: '★ పైలట్ ఫ్రీ',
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
    quickPayBtn: '₹ చెల్లించు',
    assistantLabel: 'PG అసిస్టెంట్',
    promptUnpaid: 'ఎవరు బాకీ?',
    promptWhatsapp: 'WhatsApp మెసేజ్',
    promptLeads: (leads) => `${leads} లీడ్స్ ఎందుకు?`,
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
    ? `/dashboard/properties/${primaryPropertyId}/logbook`
    : '/dashboard/properties';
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
      title: 'Import Existing Students',
      subtitle: hasStudents
        ? `${studentsCount} active residents mapped`
        : 'Safe mode import — assign students & rent balances in bulk',
      completed: hasStudents,
      to: hasRooms ? logbookRoute : '/dashboard/tenants?new=1',
      ctaLabel: hasRooms ? 'Assign Students' : 'Add Student',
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
    ? `/dashboard/properties/${primaryPropertyId}/logbook`
    : '/dashboard/tenants?new=1';

  if (promptId === 'unpaid') {
    if (studentsCount === 0) {
      return {
        promptId,
        title: "Who hasn't paid?",
        summary: 'No students are assigned yet, so there are ₹0 pending dues right now.',
        bullets: [
          'Assign or bulk-import existing students first so monthly rent tracking begins automatically.',
        ],
        actions: [
          { label: 'Import Existing PG Sheet', to: logbookRoute, primary: true },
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
    return {
      promptId,
      title: "Who hasn't paid?",
      summary: `${unpaidItems.length} student${unpaidItems.length === 1 ? '' : 's'} owe ₹${totalPending.toLocaleString('en-IN')} in total.`,
      bullets: unpaidItems.slice(0, 3).map(
        (u) =>
          `${u.tenantName}${u.roomNumber ? ` (Room ${u.roomNumber})` : ''} — ₹${u.balanceDue.toLocaleString('en-IN')} (${u.periodLabel})`
      ),
      actions: [
        { label: 'Collect Pending Rent', to: '/dashboard/billing', primary: true },
      ],
    };
  }

  if (promptId === 'whatsapp') {
    const sample = unpaidItems[0];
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
