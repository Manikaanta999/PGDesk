import type { LanguageCode } from './i18n';

export type PaymentStatusChoice = 'PAID' | 'PENDING' | 'PARTIAL';

export interface LogbookCopy {
  pageTitle: string;
  loadingTitle: string;
  loadingBreadcrumb: string;
  breadcrumb: (propertyName: string) => string;
  backToHostels: string;
  safeModeBanner: string;
  safeModeAdoptBanner: string;
  advancedToggle: string;
  advancedOnHint: string;
  moreActionsAria: string;
  startFreshMenuLabel: string;
  startFreshMenuDesc: string;
  startFreshConfirmTitle: string;
  startFreshConfirmDesc: string;
  startFreshConfirmBtn: string;
  cancelBtn: string;
  studentsHeading: string;
  studentsSubheading: string;
  addStudent: string;
  studentCardTitle: (index: number) => string;
  removeStudentAria: (index: number) => string;
  studentKeyLabel: string;
  nameLabel: string;
  namePlaceholder: string;
  phoneLabel: string;
  phonePlaceholder: string;
  roomBedLabel: string;
  selectBedPlaceholder: string;
  bedFree: string;
  bedOccupied: string;
  bedReserved: string;
  bedFix: string;
  monthlyRentLabel: string;
  rentStatusLabel: string;
  statusPaid: string;
  statusPending: string;
  statusPartial: string;
  paidHint: string;
  pendingBalanceLabel: string;
  pendingBalanceHint: (rent: number, pending: number) => string;
  moreDetailsShow: string;
  moreDetailsHide: string;
  emailLabel: string;
  emailPlaceholder: string;
  joinDateLabel: string;
  dueDateLabel: string;
  dueDateAutoHint: string;
  pastPaymentsTitle: string;
  pastPaymentsOptional: string;
  pastPaymentsDesc: string;
  addPastPayment: string;
  noPastPayments: string;
  pastPaymentStudentLabel: string;
  pastPaymentAmountAria: string;
  pastPaymentDateAria: string;
  pastPaymentMethodAria: string;
  pastPaymentRefAria: string;
  methodUnknown: string;
  methodCash: string;
  methodUpi: string;
  methodBank: string;
  methodOnline: string;
  csvSectionTitle: string;
  csvSectionHint: string;
  downloadStudentsCsv: string;
  downloadPastPaymentsCsv: string;
  uploadStudentsCsv: string;
  readingStudentsCsv: string;
  uploadPastPaymentsCsv: string;
  readingPastPaymentsCsv: string;
  reviewButton: string;
  pleaseWait: string;
  reviewHeading: string;
  summaryStudents: string;
  summaryBedsFilled: string;
  summaryPendingBalance: string;
  summaryPastPayments: string;
  issuesHeading: string;
  confirmLabel: string;
  confirmAdoptLabel: string;
  finishButton: string;
  finishingButton: string;
  activeHeading: string;
  activeDesc: (name: string, dateText: string) => string;
  activePreviousHint: string;
  addPreviousStay: string;
  manageClosedHostels: string;
  existingHeading: string;
  existingHint: string;
  existingResidents: string;
  existingBills: string;
  existingPayments: string;
  existingTotal: string;
}

const EN_COPY: LogbookCopy = {
  pageTitle: 'Hostel setup',
  loadingTitle: 'Hostel setup',
  loadingBreadcrumb: 'Home / Hostels / Setup',
  breadcrumb: (name) => `Home / Hostels / ${name} / Setup`,
  backToHostels: 'Back to hostels',
  safeModeBanner: 'Safe mode: No bills or WhatsApp messages will go out until you click Finish.',
  safeModeAdoptBanner:
    'Safe mode: Existing student and bill records were found. No bills or WhatsApp messages will go out until you click Finish.',
  advancedToggle: 'Advanced',
  advancedOnHint: 'Showing internal student key IDs (for CSV matching).',
  moreActionsAria: 'More setup options',
  startFreshMenuLabel: 'Start Fresh (Empty Hostel)',
  startFreshMenuDesc: 'No existing students yet — skip import and turn on billing right away.',
  startFreshConfirmTitle: 'Start with an empty hostel?',
  startFreshConfirmDesc:
    'This activates billing for a brand-new hostel with 0 students. You can add or invite students anytime from Rooms & Beds.',
  startFreshConfirmBtn: 'Yes, Start Fresh',
  cancelBtn: 'Cancel',
  studentsHeading: 'Current students',
  studentsSubheading: 'Add the students already staying in your hostel, then tap whether this month is Paid, Pending, or Partial.',
  addStudent: 'Add student',
  studentCardTitle: (index) => `Student ${index + 1}`,
  removeStudentAria: (index) => `Remove student ${index + 1}`,
  studentKeyLabel: 'Student ID (for CSV)',
  nameLabel: 'Name',
  namePlaceholder: 'e.g. Ravi Kumar',
  phoneLabel: 'Phone',
  phonePlaceholder: '10-digit mobile',
  roomBedLabel: 'Room & Bed',
  selectBedPlaceholder: 'Choose room & bed',
  bedFree: 'Free',
  bedOccupied: 'Occupied',
  bedReserved: 'Reserved',
  bedFix: 'Fix',
  monthlyRentLabel: 'Monthly Rent (₹)',
  rentStatusLabel: 'Current rent status',
  statusPaid: 'Paid',
  statusPending: 'Pending',
  statusPartial: 'Partial',
  paidHint: 'No balance due right now.',
  pendingBalanceLabel: 'Pending balance (₹)',
  pendingBalanceHint: (rent, pending) =>
    rent > 0 && pending > 0 && pending < rent
      ? `₹${(rent - pending).toLocaleString('en-IN')} paid · ₹${pending.toLocaleString('en-IN')} still pending`
      : 'Amount still unpaid from before today.',
  moreDetailsShow: '+ More details',
  moreDetailsHide: '− Fewer details',
  emailLabel: 'Email (optional)',
  emailPlaceholder: 'student@example.com',
  joinDateLabel: 'Joining date',
  dueDateLabel: 'Due date',
  dueDateAutoHint: 'Auto-set to today when balance is pending.',
  pastPaymentsTitle: 'Past payments',
  pastPaymentsOptional: 'Optional',
  pastPaymentsDesc: 'Only add individual past payment dates or receipts if you need them in the ledger.',
  addPastPayment: 'Add past payment',
  noPastPayments: 'No past payments added.',
  pastPaymentStudentLabel: 'Student',
  pastPaymentAmountAria: 'Past payment amount',
  pastPaymentDateAria: 'Past payment date',
  pastPaymentMethodAria: 'Past payment method',
  pastPaymentRefAria: 'Past payment note or reference',
  methodUnknown: 'Not recorded',
  methodCash: 'Cash',
  methodUpi: 'UPI',
  methodBank: 'Bank',
  methodOnline: 'Online',
  csvSectionTitle: 'Have an Excel / CSV list? Import instead',
  csvSectionHint: 'Dates use YYYY-MM-DD format and whole rupee amounts.',
  downloadStudentsCsv: 'Students CSV template',
  downloadPastPaymentsCsv: 'Past payments CSV template',
  uploadStudentsCsv: 'Import students CSV',
  readingStudentsCsv: 'Reading students…',
  uploadPastPaymentsCsv: 'Import past payments CSV',
  readingPastPaymentsCsv: 'Reading past payments…',
  reviewButton: 'Review & Continue',
  pleaseWait: 'Checking…',
  reviewHeading: 'Check before you Finish',
  summaryStudents: 'Students',
  summaryBedsFilled: 'Beds filled',
  summaryPendingBalance: 'Pending balance (₹)',
  summaryPastPayments: 'Past payments',
  issuesHeading: 'Please fix these details',
  confirmLabel: 'I have checked these students, rooms, and rent balances — turn on billing.',
  confirmAdoptLabel: 'I have checked these existing hostel records — keep them and turn on billing.',
  finishButton: 'Finish',
  finishingButton: 'Finishing…',
  activeHeading: 'Hostel setup is active',
  activeDesc: (name, dateText) =>
    `Monthly billing and reminders are active for ${name}.${dateText ? ` Activated ${dateText}.` : ''}`,
  activePreviousHint: 'Want to record past moved-out students without filling active beds?',
  addPreviousStay: 'Add Previous Stay',
  manageClosedHostels: 'Manage Old / Closed Hostels',
  existingHeading: 'Existing records found',
  existingHint: 'Compare these numbers with your Students and Rent pages before clicking Finish.',
  existingResidents: 'Students (active)',
  existingBills: 'Bills (regular / opening)',
  existingPayments: 'Payments (regular / past)',
  existingTotal: 'Total records',
};

const TE_COPY: LogbookCopy = {
  pageTitle: 'హాస్టల్ సెటప్',
  loadingTitle: 'హాస్టల్ సెటప్',
  loadingBreadcrumb: 'హోమ్ / హాస్టళ్లు / సెటప్',
  breadcrumb: (name) => `హోమ్ / హాస్టళ్లు / ${name} / సెటప్`,
  backToHostels: 'హాస్టళ్లకు తిరిగి వెళ్లండి',
  safeModeBanner: 'సేఫ్ మోడ్: మీరు పూర్తి చేయి నొక్కే వరకు ఎలాంటి బిల్లులు లేదా WhatsApp మెసేజ్‌లు వెళ్లవు.',
  safeModeAdoptBanner:
    'సేఫ్ మోడ్: పాత వివరాలు ఉన్నాయి. మీరు పూర్తి చేయి నొక్కే వరకు బిల్లులు లేదా WhatsApp మెసేజ్‌లు వెళ్లవు.',
  advancedToggle: 'అడ్వాన్స్‌డ్',
  advancedOnHint: 'CSV కోసం అంతర్గత విద్యార్థి IDలు చూపిస్తున్నాము.',
  moreActionsAria: 'మరిన్ని సెటప్ ఆప్షన్లు',
  startFreshMenuLabel: 'కొత్తగా ప్రారంభించు (ఖాళీ హాస్టల్)',
  startFreshMenuDesc: 'ప్రస్తుతం విద్యార్థులు లేరు — వెంటనే బిల్లింగ్ ప్రారంభించండి.',
  startFreshConfirmTitle: 'ఖాళీ హాస్టల్‌తో ప్రారంభించాలా?',
  startFreshConfirmDesc:
    'ఇది 0 మంది విద్యార్థులతో బిల్లింగ్‌ను ఆన్ చేస్తుంది. మీరు తర్వాత గదులు & బెడ్ల నుండి విద్యార్థులను చేర్చవచ్చు.',
  startFreshConfirmBtn: 'అవును, కొత్తగా ప్రారంభించు',
  cancelBtn: 'రద్దు',
  studentsHeading: 'ప్రస్తుత విద్యార్థులు',
  studentsSubheading: 'ఉంటున్న విద్యార్థులను చేర్చి, ఈ నెల అద్దె చెల్లించారా / బాకీ ఉందా / సగం చెల్లించారా ఎంచుకోండి.',
  addStudent: 'విద్యార్థిని చేర్చు',
  studentCardTitle: (index) => `విద్యార్థి ${index + 1}`,
  removeStudentAria: (index) => `విద్యార్థి ${index + 1}ను తొలగించు`,
  studentKeyLabel: 'విద్యార్థి ID (CSV)',
  nameLabel: 'పేరు',
  namePlaceholder: 'ఉదా. రవి కుమార్',
  phoneLabel: 'ఫోన్',
  phonePlaceholder: '10 అంకెల నంబర్',
  roomBedLabel: 'గది & బెడ్',
  selectBedPlaceholder: 'గది & బెడ్ ఎంచుకోండి',
  bedFree: 'ఖాళీ',
  bedOccupied: 'నిండింది',
  bedReserved: 'రిజర్వ్',
  bedFix: 'మరమ్మతు',
  monthlyRentLabel: 'నెల అద్దె (₹)',
  rentStatusLabel: 'ప్రస్తుత అద్దె స్థితి',
  statusPaid: 'చెల్లించారు',
  statusPending: 'బాకీ ఉంది',
  statusPartial: 'సగం చెల్లింపు',
  paidHint: 'ప్రస్తుతం ఎలాంటి బాకీ లేదు.',
  pendingBalanceLabel: 'బాకీ ఉన్న బ్యాలెన్స్ (₹)',
  pendingBalanceHint: (rent, pending) =>
    rent > 0 && pending > 0 && pending < rent
      ? `₹${(rent - pending).toLocaleString('en-IN')} చెల్లించారు · ₹${pending.toLocaleString('en-IN')} బాకీ`
      : 'ఇప్పటి వరకు చెల్లించాల్సిన బాకీ మొత్తం.',
  moreDetailsShow: '+ మరిన్ని వివరాలు',
  moreDetailsHide: '− వివరాలు దాచు',
  emailLabel: 'ఇమెయిల్ (ఐచ్ఛికం)',
  emailPlaceholder: 'student@example.com',
  joinDateLabel: 'చేరిన తేదీ',
  dueDateLabel: 'చివరి తేదీ',
  dueDateAutoHint: 'బాకీ ఉన్నప్పుడు తేదీ దానంతట అదే ఈరోజుగా సెట్ అవుతుంది.',
  pastPaymentsTitle: 'గత చెల్లింపులు',
  pastPaymentsOptional: 'ఐచ్ఛికం',
  pastPaymentsDesc: 'అవసరమైతే మాత్రమే పాత రసీదులు లేదా చెల్లింపు తేదీలను చేర్చండి.',
  addPastPayment: 'గత చెల్లింపు చేర్చు',
  noPastPayments: 'గత చెల్లింపులు చేర్చలేదు.',
  pastPaymentStudentLabel: 'విద్యార్థి',
  pastPaymentAmountAria: 'గత చెల్లింపు మొత్తం',
  pastPaymentDateAria: 'గత చెల్లింపు తేదీ',
  pastPaymentMethodAria: 'చెల్లింపు విధానం',
  pastPaymentRefAria: 'రిఫరెన్స్ నోట్',
  methodUnknown: 'నమోదు కాలేదు',
  methodCash: 'నగదు',
  methodUpi: 'UPI',
  methodBank: 'బ్యాంక్',
  methodOnline: 'ఆన్‌లైన్',
  csvSectionTitle: 'Excel / CSV జాబితా ఉందా? ఇక్కడ అప్‌లోడ్ చేయండి',
  csvSectionHint: 'తేదీలు YYYY-MM-DD రూపంలో, మొత్తాలు పూర్తి రూపాయల్లో ఉండాలి.',
  downloadStudentsCsv: 'విద్యార్థుల CSV నమూనా',
  downloadPastPaymentsCsv: 'గత చెల్లింపుల CSV నమూనా',
  uploadStudentsCsv: 'విద్యార్థుల CSV అప్‌లోడ్',
  readingStudentsCsv: 'చదువుతోంది…',
  uploadPastPaymentsCsv: 'గత చెల్లింపుల CSV అప్‌లోడ్',
  readingPastPaymentsCsv: 'చదువుతోంది…',
  reviewButton: 'వివరాలు చూసి కొనసాగండి',
  pleaseWait: 'తనిఖీ చేస్తోంది…',
  reviewHeading: 'పూర్తి చేసే ముందు చూసుకోండి',
  summaryStudents: 'విద్యార్థులు',
  summaryBedsFilled: 'నిండిన బెడ్లు',
  summaryPendingBalance: 'బాకీ బ్యాలెన్స్ (₹)',
  summaryPastPayments: 'గత చెల్లింపులు',
  issuesHeading: 'దయచేసి ఈ వివరాలను సరిచేయండి',
  confirmLabel: 'విద్యార్థులు, గదులు మరియు అద్దె బాకీలను సరిచూశాను — బిల్లింగ్ ఆన్ చేయండి.',
  confirmAdoptLabel: 'ఇప్పటికే ఉన్న హాస్టల్ రికార్డులను చూశాను — బిల్లింగ్ ఆన్ చేయండి.',
  finishButton: 'పూర్తి చేయి',
  finishingButton: 'పూర్తి చేస్తోంది…',
  activeHeading: 'హాస్టల్ సెటప్ సిద్ధంగా ఉంది',
  activeDesc: (name, dateText) =>
    `${name} కోసం నెలవారీ బిల్లింగ్ మరియు రిమైండర్లు ఆన్ అయ్యాయి.${dateText ? ` (${dateText})` : ''}`,
  activePreviousHint: 'ఖాళీ బెడ్లను నింపకుండా పాత విద్యార్థుల వివరాలు చేర్చాలా?',
  addPreviousStay: 'పాత బస వివరాలు చేర్చు',
  manageClosedHostels: 'పాత హాస్టళ్లను నిర్వహించు',
  existingHeading: 'పాత రికార్డులు ఉన్నాయి',
  existingHint: 'పూర్తి చేయి నొక్కే ముందు విద్యార్థులు & అద్దె పేజీలతో ఈ సంఖ్యలను పోల్చుకోండి.',
  existingResidents: 'విద్యార్థులు (సక్రియం)',
  existingBills: 'బిల్లులు (సాధారణ / ప్రారంభ)',
  existingPayments: 'చెల్లింపులు (సాధారణ / గత)',
  existingTotal: 'మొత్తం రికార్డులు',
};

export function getLogbookCopy(language: LanguageCode): LogbookCopy {
  return language === 'te' ? TE_COPY : EN_COPY;
}

export function inferPaymentStatus(monthlyRent: string | number, openingBalance: string | number): PaymentStatusChoice {
  const balance = Number(openingBalance) || 0;
  if (balance <= 0) return 'PAID';
  const rent = Number(monthlyRent) || 0;
  if (rent > 0 && balance < rent) return 'PARTIAL';
  return 'PENDING';
}

export function applyPaymentStatusChange(params: {
  nextStatus: PaymentStatusChoice;
  monthlyRent: string | number;
  currentBalance: string | number;
  currentDueDate: string;
  todayIso: string;
}): {
  paymentStatus: PaymentStatusChoice;
  openingBalance: string | number;
  dueDate: string;
} {
  const { nextStatus, monthlyRent, currentBalance, currentDueDate, todayIso } = params;
  const rent = Number(monthlyRent) || 0;
  const balance = Number(currentBalance) || 0;

  if (nextStatus === 'PAID') {
    return {
      paymentStatus: 'PAID',
      openingBalance: 0,
      dueDate: currentDueDate,
    };
  }

  if (nextStatus === 'PENDING') {
    return {
      paymentStatus: 'PENDING',
      openingBalance: rent > 0 ? rent : balance > 0 ? balance : '',
      dueDate: currentDueDate || todayIso,
    };
  }

  // PARTIAL: keep positive balance if it's already partial (< rent or custom when rent unset); otherwise clear so owner types remaining balance
  const keepBalance = balance > 0 && (rent <= 0 || balance < rent);
  return {
    paymentStatus: 'PARTIAL',
    openingBalance: keepBalance ? balance : '',
    dueDate: currentDueDate || todayIso,
  };
}
