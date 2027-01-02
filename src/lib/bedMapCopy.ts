import type { LanguageCode } from './i18n';

export type BedStatusFilter = 'ALL' | 'VACANT' | 'OCCUPIED' | 'RESERVED' | 'MAINTENANCE';
export type BedMapViewMode = 'grid' | 'list';

export interface BedMapCopy {
  sectionTitle: string;
  rooms: string;
  beds: string;
  busy: string;
  free: string;
  allFloors: string;
  addFloor: string;
  addRoom: string;
  bulkAddRooms: string;
  addMenuLabel: string;
  editHostel: string;
  editRoom: string;
  setCapacity: string;
  markAsManagement: string;
  convertToRentable: string;
  managementBadge: string;
  nonBillableHint: string;
  managementShort: string;
  blocksView: string;
  listView: string;
  searchPlaceholder: string;
  clearSearch: string;
  searchingAllFloors: string;
  scrollFiltersMore: string;
  filterAll: string;
  filterVacant: string;
  filterOccupied: string;
  filterReserved: string;
  filterMaintenance: string;
  addShort: string;
  holdShort: string;
  fixShort: string;
  noticeShort: string;
  statusVacantText: string;
  statusOccupiedText: string;
  statusHoldText: string;
  statusFixText: string;
  noMatchingBeds: string;
  resetFilter: string;
  assignStudent: string;
  reserve: string;
  maintenance: string;
  markVacant: string;
  callStudent: string;
  recordRent: string;
  shiftBed: string;
  swapBed: string;
  rearrangeBeds: string;
  viewProfile: string;
  vacateBed: string;
  bedNoteLabel: string;
  tapBedHint: string;
  existingShortcutTitle: string;
  existingShortcutAction: string;
  dismissShortcut: string;
  ariaTapToAssign: string;
  ariaTapToManage: string;
  ariaTapToUpdate: string;
}

const BED_MAP_COPY: Record<LanguageCode, BedMapCopy> = {
  en: {
    sectionTitle: 'Rooms & Beds',
    rooms: 'Rooms',
    beds: 'Beds',
    busy: 'Busy',
    free: 'Free',
    allFloors: 'All',
    addFloor: '+ Floor',
    addRoom: 'Add Room & Beds',
    bulkAddRooms: 'Bulk Add Floors / Rooms',
    addMenuLabel: '+ Add',
    editHostel: 'Edit Hostel',
    editRoom: 'Edit Room',
    setCapacity: 'Set Beds',
    markAsManagement: 'Mark as Management Room',
    convertToRentable: 'Convert to Rentable Room',
    managementBadge: 'Management',
    nonBillableHint: 'Non-billable internal room • 0 billable beds',
    managementShort: 'Mgmt',
    blocksView: 'Blocks',
    listView: 'List',
    searchPlaceholder: 'Search room # or student name...',
    clearSearch: 'Clear search',
    searchingAllFloors: 'Showing matches across all floors',
    scrollFiltersMore: 'Scroll filters right',
    filterAll: 'All',
    filterVacant: 'Vacant',
    filterOccupied: 'Occupied',
    filterReserved: 'Hold',
    filterMaintenance: 'Fix',
    addShort: '+ Add',
    holdShort: 'Hold',
    fixShort: 'Fix',
    noticeShort: 'Notice',
    statusVacantText: 'Vacant',
    statusOccupiedText: 'Occupied',
    statusHoldText: 'Hold',
    statusFixText: 'Fix',
    noMatchingBeds: 'No rooms or beds match your current search or filter.',
    resetFilter: 'Reset filters',
    assignStudent: 'Assign Student',
    reserve: 'Reserve',
    maintenance: 'Maintenance',
    markVacant: 'Mark Vacant',
    callStudent: 'Call',
    recordRent: 'Record Rent',
    shiftBed: 'Shift / Swap',
    swapBed: 'Swap',
    rearrangeBeds: 'Rearrange Beds',
    viewProfile: 'View Profile',
    vacateBed: 'Vacate',
    bedNoteLabel: 'Bed Note (Optional)',
    tapBedHint: 'Tap any bed tile to assign, hold, or manage student.',
    existingShortcutTitle: 'Have students already staying? Bulk-import rooms & balances safely.',
    existingShortcutAction: 'Assign existing students',
    dismissShortcut: 'Dismiss existing students shortcut',
    ariaTapToAssign: 'Tap to assign student',
    ariaTapToManage: 'Tap to manage resident',
    ariaTapToUpdate: 'Tap to update bed status',
  },
  te: {
    sectionTitle: 'గదులు & బెడ్లు',
    rooms: 'గదులు',
    beds: 'బెడ్లు',
    busy: 'నిండివి',
    free: 'ఖాళీ',
    allFloors: 'అన్నీ',
    addFloor: '+ ఫ్లోర్',
    addRoom: 'ఒక గది చేర్చు',
    bulkAddRooms: 'బల్క్ గదులు / ఫ్లోర్లు చేర్చు',
    addMenuLabel: '+ చేర్చు',
    editHostel: 'హాస్టల్ మార్చు',
    editRoom: 'గది మార్చు',
    setCapacity: 'బెడ్ల సంఖ్య',
    markAsManagement: 'మేనేజ్‌మెంట్ గదిగా మార్చు',
    convertToRentable: 'అద్దె గదిగా మార్చు',
    managementBadge: 'మేనేజ్‌మెంట్',
    nonBillableHint: 'బిల్లు లేని అంతర్గత గది • 0 బెడ్లు',
    managementShort: 'నిర్వహణ',
    blocksView: 'బ్లాక్స్',
    listView: 'లిస్ట్',
    searchPlaceholder: 'గది # లేదా పేరు వెతకండి...',
    clearSearch: 'వెతుకుట క్లియర్ చేయి',
    searchingAllFloors: 'అన్ని ఫ్లోర్లలో ఫలితాలు చూపిస్తున్నాము',
    scrollFiltersMore: 'మరిన్ని ఫిల్టర్లు చూడండి',
    filterAll: 'అన్నీ',
    filterVacant: 'ఖాళీ',
    filterOccupied: 'నిండివి',
    filterReserved: 'రిజర్వ్',
    filterMaintenance: 'రిపేర్',
    addShort: '+ చేర్చు',
    holdShort: 'రిజర్వ్',
    fixShort: 'రిపేర్',
    noticeShort: 'నోటీసు',
    statusVacantText: 'ఖాళీ',
    statusOccupiedText: 'నిండింది',
    statusHoldText: 'రిజర్వ్',
    statusFixText: 'రిపేర్',
    noMatchingBeds: 'మీ వెతుకుట లేదా ఫిల్టర్‌కు గదులు లేవు.',
    resetFilter: 'ఫిల్టర్లు రీసెట్ చేయి',
    assignStudent: 'విద్యార్థి చేర్చు',
    reserve: 'రిజర్వ్ చేయి',
    maintenance: 'రిపేర్ మార్క్',
    markVacant: 'ఖాళీ చేయి',
    callStudent: 'కాల్',
    recordRent: 'అద్దె కట్టు',
    shiftBed: 'మార్చు / స్వాప్',
    swapBed: 'స్వాప్',
    rearrangeBeds: 'బెడ్లు మార్చు',
    viewProfile: 'ప్రొఫైల్',
    vacateBed: 'ఖాళీ చేయి',
    bedNoteLabel: 'బెడ్ నోట్ (ఐచ్ఛికం)',
    tapBedHint: 'వివరాలు చూడటానికి లేదా చేర్చడానికి బెడ్ నొక్కండి.',
    existingShortcutTitle: 'ఇప్పటికే విద్యార్థులు ఉన్నారా? ఒకేసారి పాత జాబితా చేర్చండి.',
    existingShortcutAction: 'ఇప్పటికే ఉన్న విద్యార్థులను చేర్చండి',
    dismissShortcut: 'ఈ సూచనను దాచు',
    ariaTapToAssign: 'విద్యార్థిని చేర్చడానికి నొక్కండి',
    ariaTapToManage: 'విద్యార్థి వివరాల కోసం నొక్కండి',
    ariaTapToUpdate: 'బెడ్ స్థితి మార్చడానికి నొక్కండి',
  },
};

export function getBedMapCopy(lang: LanguageCode): BedMapCopy {
  return BED_MAP_COPY[lang] ?? BED_MAP_COPY.en;
}

export function formatShortOrdinalFloor(floorNumber: number, fallbackName: string): string {
  if (Number.isInteger(floorNumber) && floorNumber > 0) {
    const mod100 = floorNumber % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${floorNumber}th`;
    const mod10 = floorNumber % 10;
    if (mod10 === 1) return `${floorNumber}st`;
    if (mod10 === 2) return `${floorNumber}nd`;
    if (mod10 === 3) return `${floorNumber}rd`;
    return `${floorNumber}th`;
  }
  const clean = fallbackName.trim();
  return clean.length > 8 ? `${clean.slice(0, 7)}…` : clean || 'Floor';
}

export function formatCompactRupee(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '₹0';
  if (amount >= 1000) {
    const k = amount / 1000;
    const rounded = Number.isInteger(k) ? String(k) : k.toFixed(1).replace(/\.0$/, '');
    return `₹${rounded}k`;
  }
  return `₹${Math.round(amount)}`;
}

export function formatCompactBedCode(bedLabel: string, index: number): string {
  const clean = String(bedLabel || '').trim();
  const bedNumMatch = clean.match(/^bed\s*[-#]?\s*(\d+)$/i);
  if (bedNumMatch) return `B${bedNumMatch[1]}`;
  const suffixMatch = clean.match(/[-/]([A-Za-z0-9]{1,3})$/);
  if (suffixMatch && clean.length > 5) return suffixMatch[1].toUpperCase();
  if (clean.length > 0 && clean.length <= 6) return clean;
  return `B${index + 1}`;
}

export function getResidentFirstName(fullName: string): string {
  const clean = String(fullName || '').trim();
  if (!clean) return 'Resident';
  const first = clean.split(/\s+/)[0] || clean;
  return first.charAt(0).toUpperCase() + first.slice(1);
}

export function matchesRoomOrStudentQuery(params: {
  query: string;
  roomNumber: string;
  bedLabel: string;
  tenantName?: string | null;
  tenantPhone?: string | null;
}): { roomMatch: boolean; bedMatch: boolean } {
  const q = params.query.trim().toLowerCase();
  if (!q) return { roomMatch: true, bedMatch: true };

  const roomText = `room ${params.roomNumber}`.toLowerCase();
  const roomMatch =
    params.roomNumber.toLowerCase().includes(q) || roomText.includes(q);
  const bedText = params.bedLabel.toLowerCase();
  const tenantName = (params.tenantName || '').toLowerCase();
  const tenantPhone = (params.tenantPhone || '').toLowerCase();
  const bedMatch =
    bedText.includes(q) ||
    (tenantName.length > 0 && tenantName.includes(q)) ||
    (tenantPhone.length > 0 && tenantPhone.includes(q));

  return { roomMatch, bedMatch };
}

export function buildBedTileAriaLabel(params: {
  roomNumber: string;
  bedLabel: string;
  status: 'VACANT' | 'OCCUPIED' | 'RESERVED' | 'MAINTENANCE';
  tenantName?: string | null;
  copy: BedMapCopy;
}): string {
  const { roomNumber, bedLabel, status, tenantName, copy } = params;
  if (status === 'VACANT') {
    return `Room ${roomNumber}, ${bedLabel}, ${copy.statusVacantText}. ${copy.ariaTapToAssign}`;
  }
  if (status === 'OCCUPIED') {
    const occupant = tenantName ? ` by ${tenantName}` : '';
    return `Room ${roomNumber}, ${bedLabel}, ${copy.statusOccupiedText}${occupant}. ${copy.ariaTapToManage}`;
  }
  if (status === 'RESERVED') {
    return `Room ${roomNumber}, ${bedLabel}, ${copy.statusHoldText}. ${copy.ariaTapToUpdate}`;
  }
  return `Room ${roomNumber}, ${bedLabel}, ${copy.statusFixText}. ${copy.ariaTapToUpdate}`;
}
