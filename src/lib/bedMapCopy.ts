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
  editHostel: string;
  editRoom: string;
  setCapacity: string;
  blocksView: string;
  listView: string;
  filterAll: string;
  filterVacant: string;
  filterOccupied: string;
  filterReserved: string;
  filterMaintenance: string;
  addShort: string;
  holdShort: string;
  fixShort: string;
  noticeShort: string;
  noMatchingBeds: string;
  resetFilter: string;
  assignStudent: string;
  reserve: string;
  maintenance: string;
  markVacant: string;
  callStudent: string;
  recordRent: string;
  shiftBed: string;
  vacateBed: string;
  bedNoteLabel: string;
  tapBedHint: string;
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
    editHostel: 'Edit Hostel',
    editRoom: 'Edit Room',
    setCapacity: 'Set Beds',
    blocksView: 'Blocks',
    listView: 'List',
    filterAll: 'All',
    filterVacant: 'Vacant',
    filterOccupied: 'Occupied',
    filterReserved: 'Hold',
    filterMaintenance: 'Fix',
    addShort: '+ Add',
    holdShort: 'Hold',
    fixShort: 'Fix',
    noticeShort: 'Notice',
    noMatchingBeds: 'No beds match this filter on the selected floor.',
    resetFilter: 'Show All Beds',
    assignStudent: 'Assign Student',
    reserve: 'Reserve',
    maintenance: 'Maintenance',
    markVacant: 'Mark Vacant',
    callStudent: 'Call',
    recordRent: 'Record Rent',
    shiftBed: 'Shift',
    vacateBed: 'Vacate',
    bedNoteLabel: 'Bed Note (Optional)',
    tapBedHint: 'Tap any bed tile to assign, hold, or check student.',
  },
  te: {
    sectionTitle: 'గదులు & బెడ్లు',
    rooms: 'గదులు',
    beds: 'బెడ్లు',
    busy: 'నిండివి',
    free: 'ఖాళీ',
    allFloors: 'అన్నీ',
    addFloor: '+ ఫ్లోర్',
    addRoom: 'గది చేర్చు',
    editHostel: 'హాస్టల్ మార్చు',
    editRoom: 'గది మార్చు',
    setCapacity: 'బెడ్ల సంఖ్య',
    blocksView: 'బ్లాక్స్',
    listView: 'లిస్ట్',
    filterAll: 'అన్నీ',
    filterVacant: 'ఖాళీ',
    filterOccupied: 'నిండివి',
    filterReserved: 'రిజర్వ్',
    filterMaintenance: 'రిపేర్',
    addShort: '+ చేర్చు',
    holdShort: 'రిజర్వ్',
    fixShort: 'రిపేర్',
    noticeShort: 'నోటీసు',
    noMatchingBeds: 'ఈ ఫిల్టర్‌కు బెడ్లు లేవు.',
    resetFilter: 'అన్నీ చూపు',
    assignStudent: 'విద్యార్థి చేర్చు',
    reserve: 'రిజర్వ్ చేయి',
    maintenance: 'రిపేర్ మార్క్',
    markVacant: 'ఖాళీ చేయి',
    callStudent: 'కాల్',
    recordRent: 'అద్దె కట్టు',
    shiftBed: 'బదిలీ',
    vacateBed: 'ఖాళీ చేయి',
    bedNoteLabel: 'బెడ్ నోట్ (ఐచ్ఛికం)',
    tapBedHint: 'వివరాలు చూడటానికి లేదా చేర్చడానికి బెడ్ నొక్కండి.',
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
