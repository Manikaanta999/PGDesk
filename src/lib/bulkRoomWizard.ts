export type RoomCategory = 'RENTABLE' | 'MANAGEMENT';
export type ManagementPurpose = 'OWNER_STAY' | 'WARDEN_STAFF' | 'OFFICE' | 'STORE' | 'OTHER';
export type RoomNumberingStyle = 'STANDARD' | 'CONTINUOUS';
export type GroundFloorFormat = 'G_PREFIX' | 'ZERO_PREFIX';

export const MANAGEMENT_PURPOSES: ReadonlyArray<{ id: ManagementPurpose; label: string }> = [
  { id: 'OWNER_STAY', label: 'Owner Stay' },
  { id: 'WARDEN_STAFF', label: 'Warden / Staff' },
  { id: 'OFFICE', label: 'Office' },
  { id: 'STORE', label: 'Store / Utility' },
  { id: 'OTHER', label: 'Other Internal' },
];

export function formatManagementPurposeLabel(purpose?: string | null): string {
  const match = MANAGEMENT_PURPOSES.find((item) => item.id === purpose);
  return match?.label ?? 'Internal Room';
}

export function formatFloorDisplayName(floorNumber: number): string {
  if (floorNumber === 0) return 'Ground Floor';
  const mod100 = floorNumber % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${floorNumber}th Floor`;
  const mod10 = floorNumber % 10;
  if (mod10 === 1) return `${floorNumber}st Floor`;
  if (mod10 === 2) return `${floorNumber}nd Floor`;
  if (mod10 === 3) return `${floorNumber}rd Floor`;
  return `${floorNumber}th Floor`;
}

export function inferRoomTypeFromSharing(sharing: number): 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'DORM' {
  if (sharing <= 1) return 'SINGLE';
  if (sharing === 2) return 'DOUBLE';
  if (sharing === 3) return 'TRIPLE';
  return 'DORM';
}

export function formatGeneratedRoomNumber(params: {
  floorNumber: number;
  floorIndex: number;
  slotIndex: number;
  startRoomNum: number;
  slotsPerFloor: number;
  style: RoomNumberingStyle;
  groundFormat?: GroundFloorFormat;
  prefix?: string;
}): string {
  const cleanPrefix = (params.prefix || '').trim();
  const roomOrd = params.startRoomNum + params.slotIndex;
  let core: string;

  if (params.style === 'CONTINUOUS') {
    core = String(params.startRoomNum + params.floorIndex * params.slotsPerFloor + params.slotIndex);
  } else if (params.floorNumber === 0) {
    const padded = String(roomOrd).padStart(2, '0');
    core = params.groundFormat === 'ZERO_PREFIX' ? `0${padded}` : `G${padded}`;
  } else {
    core = `${params.floorNumber}${String(roomOrd).padStart(2, '0')}`;
  }

  return cleanPrefix ? `${cleanPrefix}${core}` : core;
}

export interface WizardRoomCell {
  key: string;
  floorNumber: number;
  floorLabel: string;
  slotIndex: number;
  slotLabel: string;
  roomNumber: string;
  existsInDb: boolean;
  removed: boolean;
  roomCategory: RoomCategory;
  managementPurpose: ManagementPurpose;
  managementNote: string;
  sharingCapacity: number;
  defaultMonthlyRent: number;
  isAc: boolean;
  attachedBath: boolean;
}

export function generateInitialWizardGrid(params: {
  startFloor: number;
  endFloor: number;
  startRoomNum: number;
  endRoomNum: number;
  style: RoomNumberingStyle;
  groundFormat: GroundFloorFormat;
  prefix: string;
  defaultSharing: number;
  rentBySharing: Record<number, number>;
  existingRoomNumbers: ReadonlySet<string>;
}): WizardRoomCell[] {
  const minFloor = Math.max(0, Math.min(50, Math.round(params.startFloor)));
  const maxFloor = Math.max(minFloor, Math.min(50, Math.round(params.endFloor)));
  const minSlot = Math.max(1, Math.min(50, Math.round(params.startRoomNum)));
  const maxSlot = Math.max(minSlot, Math.min(50, Math.round(params.endRoomNum)));
  const slotsPerFloor = maxSlot - minSlot + 1;
  const defaultRent = params.rentBySharing[params.defaultSharing] ?? 6000;

  const cells: WizardRoomCell[] = [];
  let floorIndex = 0;
  for (let floorNum = minFloor; floorNum <= maxFloor; floorNum++) {
    const floorLabel = formatFloorDisplayName(floorNum);
    for (let slotIndex = 0; slotIndex < slotsPerFloor; slotIndex++) {
      const slotNum = minSlot + slotIndex;
      const roomNumber = formatGeneratedRoomNumber({
        floorNumber: floorNum,
        floorIndex,
        slotIndex,
        startRoomNum: minSlot,
        slotsPerFloor,
        style: params.style,
        groundFormat: params.groundFormat,
        prefix: params.prefix,
      });
      const existsInDb = params.existingRoomNumbers.has(roomNumber.trim().toLowerCase());
      cells.push({
        key: `${floorNum}:${slotIndex}`,
        floorNumber: floorNum,
        floorLabel,
        slotIndex,
        slotLabel: `#${String(slotNum).padStart(2, '0')}`,
        roomNumber,
        existsInDb,
        removed: false,
        roomCategory: 'RENTABLE',
        managementPurpose: 'OWNER_STAY',
        managementNote: '',
        sharingCapacity: params.defaultSharing,
        defaultMonthlyRent: defaultRent,
        isAc: false,
        attachedBath: true,
      });
    }
    floorIndex += 1;
  }
  return cells;
}

export interface WizardGridSummary {
  floorsCount: number;
  activeNewRoomsCount: number;
  rentableRoomsCount: number;
  managementRoomsCount: number;
  acRoomsCount: number;
  nonAcRoomsCount: number;
  totalBedsCount: number;
  skippedExistingCount: number;
  removedCount: number;
  sharingBreakdown: Array<{ sharing: number; rooms: number; beds: number }>;
}

export function summarizeWizardGrid(cells: ReadonlyArray<WizardRoomCell>): WizardGridSummary {
  const activeNew = cells.filter((c) => !c.existsInDb && !c.removed);
  const floorSet = new Set(activeNew.map((c) => c.floorNumber));
  const rentable = activeNew.filter((c) => c.roomCategory === 'RENTABLE');
  const management = activeNew.filter((c) => c.roomCategory === 'MANAGEMENT');
  const bySharing = new Map<number, { sharing: number; rooms: number; beds: number }>();

  for (const r of rentable) {
    const cap = Math.max(1, r.sharingCapacity);
    const prev = bySharing.get(cap) ?? { sharing: cap, rooms: 0, beds: 0 };
    prev.rooms += 1;
    prev.beds += cap;
    bySharing.set(cap, prev);
  }

  return {
    floorsCount: floorSet.size,
    activeNewRoomsCount: activeNew.length,
    rentableRoomsCount: rentable.length,
    managementRoomsCount: management.length,
    acRoomsCount: activeNew.filter((c) => c.isAc).length,
    nonAcRoomsCount: activeNew.filter((c) => !c.isAc).length,
    totalBedsCount: rentable.reduce((s, r) => s + Math.max(1, r.sharingCapacity), 0),
    skippedExistingCount: cells.filter((c) => c.existsInDb).length,
    removedCount: cells.filter((c) => !c.existsInDb && c.removed).length,
    sharingBreakdown: Array.from(bySharing.values()).sort((a, b) => a.sharing - b.sharing),
  };
}

export type WizardBrush =
  | { kind: 'SHARING'; sharing: number }
  | { kind: 'AC' }
  | { kind: 'NON_AC' }
  | { kind: 'MANAGEMENT'; purpose: ManagementPurpose; note?: string }
  | { kind: 'REMOVE' };

export function applyBrushToCell(
  cell: WizardRoomCell,
  brush: WizardBrush,
  rentBySharing: Record<number, number>,
  options?: { toggleRemove?: boolean }
): WizardRoomCell {
  if (cell.existsInDb) return cell;

  if (brush.kind === 'REMOVE') {
    const nextRemoved = options?.toggleRemove ? !cell.removed : true;
    return {
      ...cell,
      removed: nextRemoved,
    };
  }

  if (brush.kind === 'AC') {
    if (cell.removed) return cell;
    return {
      ...cell,
      isAc: true,
    };
  }

  if (brush.kind === 'NON_AC') {
    if (cell.removed) return cell;
    return {
      ...cell,
      isAc: false,
    };
  }

  if (brush.kind === 'MANAGEMENT') {
    return {
      ...cell,
      removed: false,
      roomCategory: 'MANAGEMENT',
      managementPurpose: brush.purpose,
      managementNote: brush.note !== undefined ? brush.note : cell.managementNote,
      sharingCapacity: 0,
      defaultMonthlyRent: 0,
    };
  }

  const nextRent =
    rentBySharing[brush.sharing] ??
    (cell.defaultMonthlyRent >= 1000 ? cell.defaultMonthlyRent : 6000);
  return {
    ...cell,
    removed: false,
    roomCategory: 'RENTABLE',
    sharingCapacity: brush.sharing,
    defaultMonthlyRent: nextRent,
  };
}

export function paintColumnCells(
  cells: ReadonlyArray<WizardRoomCell>,
  slotIndex: number,
  brush: WizardBrush,
  rentBySharing: Record<number, number>
): WizardRoomCell[] {
  const targetCells = cells.filter((c) => !c.existsInDb && c.slotIndex === slotIndex);
  const allAlreadyRemoved =
    brush.kind === 'REMOVE' && targetCells.length > 0 && targetCells.every((c) => c.removed);

  return cells.map((cell) => {
    if (cell.slotIndex !== slotIndex || cell.existsInDb) return cell;
    if (brush.kind === 'REMOVE' && allAlreadyRemoved) {
      return { ...cell, removed: false };
    }
    return applyBrushToCell(cell, brush, rentBySharing);
  });
}

export function paintFloorCells(
  cells: ReadonlyArray<WizardRoomCell>,
  floorNumber: number,
  brush: WizardBrush,
  rentBySharing: Record<number, number>
): WizardRoomCell[] {
  const targetCells = cells.filter((c) => !c.existsInDb && c.floorNumber === floorNumber);
  const allAlreadyRemoved =
    brush.kind === 'REMOVE' && targetCells.length > 0 && targetCells.every((c) => c.removed);

  return cells.map((cell) => {
    if (cell.floorNumber !== floorNumber || cell.existsInDb) return cell;
    if (brush.kind === 'REMOVE' && allAlreadyRemoved) {
      return { ...cell, removed: false };
    }
    return applyBrushToCell(cell, brush, rentBySharing);
  });
}

export interface RoomFloorMismatchInfo {
  inferredFloorNumber: number;
  selectedFloorNumber: number;
  suggestedFloor: { id: number; name: string; floorNumber: number } | null;
  message: string;
}

export function inferFloorNumberFromRoomNumber(roomNumber: string): number | null {
  const clean = String(roomNumber || '').trim();
  if (!clean) return null;

  // Strip optional single/short block prefix like "A-" or "Block A "
  const normalized = clean.replace(/^[A-Za-z]{1,4}[-\s]+/, '');

  // Ground floor patterns: G01..G99 or 001..099
  if (/^G\d{1,2}$/i.test(normalized) || /^0\d{2}$/.test(normalized)) {
    return 0;
  }

  // Standard floor+2-digit room pattern: 101..999, 1001..5099
  const match = normalized.match(/^(\d{1,2})(\d{2})$/);
  if (!match) return null;

  const floorNum = Number(match[1]);
  if (!Number.isInteger(floorNum) || floorNum < 0 || floorNum > 50) return null;
  return floorNum;
}

export function detectRoomFloorMismatch(params: {
  roomNumber: string;
  selectedFloorId: number;
  floors: ReadonlyArray<{ id: number; name: string; floorNumber: number }>;
}): RoomFloorMismatchInfo | null {
  const selectedFloor = params.floors.find((f) => f.id === params.selectedFloorId);
  if (!selectedFloor) return null;

  const inferredFloorNumber = inferFloorNumberFromRoomNumber(params.roomNumber);
  if (inferredFloorNumber === null || inferredFloorNumber === selectedFloor.floorNumber) {
    return null;
  }

  const suggestedFloor =
    params.floors.find((f) => f.floorNumber === inferredFloorNumber) ?? null;
  const expectedFloorLabel =
    suggestedFloor?.name || formatFloorDisplayName(inferredFloorNumber);

  return {
    inferredFloorNumber,
    selectedFloorNumber: selectedFloor.floorNumber,
    suggestedFloor,
    message: suggestedFloor
      ? `Room ${params.roomNumber.trim()} looks like ${expectedFloorLabel}, not ${selectedFloor.name}.`
      : `Room ${params.roomNumber.trim()} looks like ${expectedFloorLabel}, but ${selectedFloor.name} is currently selected.`,
  };
}
