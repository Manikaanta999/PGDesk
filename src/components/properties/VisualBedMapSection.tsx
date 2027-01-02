import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeftRight,
  BedDouble,
  CheckCircle2,
  ChevronRight,
  Clock,
  Layers,
  LayoutGrid,
  List as ListIcon,
  MoreVertical,
  Pencil,
  Plus,
  Search,
  Shield,
  User,
  UserPlus,
  Wrench,
  X,
} from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';
import { formatManagementPurposeLabel, type ManagementPurpose } from '../../lib/bulkRoomWizard';
import {
  buildBedTileAriaLabel,
  formatCompactBedCode,
  formatCompactRupee,
  formatShortOrdinalFloor,
  getBedMapCopy,
  getResidentFirstName,
  matchesRoomOrStudentQuery,
  type BedMapViewMode,
  type BedStatusFilter,
} from '../../lib/bedMapCopy';
import { formatINR, formatTitleCase } from '../../lib/format';

export interface BedMapBedItem {
  id: number;
  roomId: number;
  bedLabel: string;
  status: 'VACANT' | 'OCCUPIED' | 'RESERVED' | 'MAINTENANCE';
  effectiveRent: number;
  monthlyRentOverride: number | null;
  notes: string | null;
  tenant: {
    id: number;
    name: string;
    phone: string | null;
    status: string;
    monthlyRent: number;
    joinDate: string;
    leaveDate: string | null;
  } | null;
}

export interface BedMapRoomItem {
  id: number;
  floorId?: number;
  roomNumber: string;
  roomType: 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'DORM';
  roomCategory?: 'RENTABLE' | 'MANAGEMENT';
  managementPurpose?: ManagementPurpose | null;
  managementNote?: string | null;
  isAc: boolean;
  attachedBath: boolean;
  rentPerBed: number;
  capacity: number;
  occupiedBeds: number;
  availableBeds: number;
  beds: BedMapBedItem[];
}

export interface BedMapFloorItem {
  id: number;
  name: string;
  floorNumber: number;
  rooms: BedMapRoomItem[];
}

export interface CompactPropertySwitcherItem {
  id: number;
  name: string;
  automationEnabled?: boolean;
  stats: {
    totalRooms: number;
    rentableRooms?: number;
    managementRoomsCount?: number;
    totalBeds: number;
    occupiedBeds: number;
    vacantBeds: number;
    reservedBeds: number;
    maintenanceBeds: number;
  };
}

interface VisualBedMapSectionProps {
  activeProperty: CompactPropertySwitcherItem;
  allProperties: readonly CompactPropertySwitcherItem[];
  floors: readonly BedMapFloorItem[];
  canManageHostel: boolean;
  onSelectProperty: (propertyId: number) => void;
  onOpenEditHostel: () => void;
  onOpenAddFloor: () => void;
  onOpenAddRoom: (preferredFloorId?: number) => void;
  onOpenBulkAddRooms?: () => void;
  onOpenEditRoom: (room: BedMapRoomItem) => void;
  onOpenRoomCapacity: (room: BedMapRoomItem) => void;
  onOpenRearrangeRoom?: (room: BedMapRoomItem) => void;
  onOpenConvertRoomType?: (room: BedMapRoomItem) => void;
  onSelectBed: (bed: BedMapBedItem, room: BedMapRoomItem) => void;
}

const TILE_STYLES: Record<
  BedMapBedItem['status'],
  { card: string; dot: string; badgeText: string; StatusIcon: typeof CheckCircle2 }
> = {
  VACANT: {
    card: 'border-emerald-400/90 bg-emerald-50/85 text-emerald-950 hover:border-emerald-600 dark:border-emerald-400/45 dark:bg-emerald-950/40 dark:text-emerald-50',
    dot: 'bg-emerald-600 dark:bg-emerald-400',
    badgeText: 'text-emerald-800 dark:text-emerald-300',
    StatusIcon: Plus,
  },
  OCCUPIED: {
    card: 'border-sky-400/90 bg-sky-50/85 text-sky-950 hover:border-sky-600 dark:border-sky-400/45 dark:bg-sky-950/40 dark:text-sky-50',
    dot: 'bg-sky-600 dark:bg-sky-400',
    badgeText: 'text-sky-900 dark:text-sky-200',
    StatusIcon: User,
  },
  RESERVED: {
    card: 'border-amber-400/90 bg-amber-50/85 text-amber-950 hover:border-amber-600 dark:border-amber-400/45 dark:bg-amber-950/40 dark:text-amber-50',
    dot: 'bg-amber-600 dark:bg-amber-400',
    badgeText: 'text-amber-900 dark:text-amber-200',
    StatusIcon: Clock,
  },
  MAINTENANCE: {
    card: 'border-rose-400/90 bg-rose-50/85 text-rose-950 hover:border-rose-600 dark:border-rose-400/45 dark:bg-rose-950/40 dark:text-rose-50',
    dot: 'bg-rose-600 dark:bg-rose-400',
    badgeText: 'text-rose-900 dark:text-rose-200',
    StatusIcon: Wrench,
  },
};

export function VisualBedMapSection({
  activeProperty,
  allProperties,
  floors,
  canManageHostel,
  onSelectProperty,
  onOpenEditHostel,
  onOpenAddFloor,
  onOpenAddRoom,
  onOpenBulkAddRooms,
  onOpenEditRoom,
  onOpenRoomCapacity,
  onOpenRearrangeRoom,
  onOpenConvertRoomType,
  onSelectBed,
}: VisualBedMapSectionProps) {
  const { language } = useLanguage();
  const copy = getBedMapCopy(language);

  const [selectedFloorId, setSelectedFloorId] = useState<'ALL' | number>('ALL');
  const [statusFilter, setStatusFilter] = useState<BedStatusFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<BedMapViewMode>('grid');
  const [openRoomMenuId, setOpenRoomMenuId] = useState<number | null>(null);
  const [mobileAddMenuOpen, setMobileAddMenuOpen] = useState(false);
  const [dismissedShortcutPropIds, setDismissedShortcutPropIds] = useState<number[]>([]);
  const [filtersScrollableRight, setFiltersScrollableRight] = useState(false);

  const roomMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const mobileAddMenuRef = useRef<HTMLDivElement | null>(null);
  const filterStripRef = useRef<HTMLDivElement | null>(null);

  // Sync default floor selection cleanly when activeProperty or floors reload
  useEffect(() => {
    if (floors.length === 0) {
      setSelectedFloorId('ALL');
      return;
    }
    setSelectedFloorId((prev) => {
      if (prev === 'ALL') return floors[0].id;
      return floors.some((f) => f.id === prev) ? prev : floors[0].id;
    });
  }, [activeProperty.id, floors]);

  useEffect(() => {
    if (openRoomMenuId === null && !mobileAddMenuOpen) return;
    const handleOutside = (e: Event) => {
      if (
        openRoomMenuId !== null &&
        roomMenuWrapRef.current &&
        !roomMenuWrapRef.current.contains(e.target as Node)
      ) {
        setOpenRoomMenuId(null);
      }
      if (
        mobileAddMenuOpen &&
        mobileAddMenuRef.current &&
        !mobileAddMenuRef.current.contains(e.target as Node)
      ) {
        setMobileAddMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenRoomMenuId(null);
        setMobileAddMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [openRoomMenuId, mobileAddMenuOpen]);

  const updateFilterScrollCue = useCallback(() => {
    const el = filterStripRef.current;
    if (!el) {
      setFiltersScrollableRight(false);
      return;
    }
    setFiltersScrollableRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 8);
  }, []);

  useEffect(() => {
    updateFilterScrollCue();
    window.addEventListener('resize', updateFilterScrollCue);
    return () => window.removeEventListener('resize', updateFilterScrollCue);
  }, [updateFilterScrollCue, floors, language]);

  const safeFloors: readonly BedMapFloorItem[] = Array.isArray(floors) ? floors : [];

  const liveCounts = useMemo(() => {
    let totalRooms = 0;
    let rentableRooms = 0;
    let managementRooms = 0;
    let totalBeds = 0;
    let vacant = 0;
    let occupied = 0;
    let reserved = 0;
    let maintenance = 0;

    for (const f of safeFloors) {
      const fRooms: readonly BedMapRoomItem[] = Array.isArray(f.rooms) ? f.rooms : [];
      totalRooms += fRooms.length;
      for (const r of fRooms) {
        if (r.roomCategory === 'MANAGEMENT') {
          managementRooms += 1;
          continue;
        }
        rentableRooms += 1;
        const rBeds: readonly BedMapBedItem[] = Array.isArray(r.beds) ? r.beds : [];
        for (const b of rBeds) {
          totalBeds += 1;
          if (b.status === 'VACANT') vacant += 1;
          else if (b.status === 'OCCUPIED') occupied += 1;
          else if (b.status === 'RESERVED') reserved += 1;
          else maintenance += 1;
        }
      }
    }

    return {
      totalRooms,
      rentableRooms,
      managementRooms,
      totalBeds,
      vacant,
      occupied,
      reserved,
      maintenance,
    };
  }, [safeFloors]);

  const hasSearchQuery = searchQuery.trim().length > 0;

  // When searching by room # or student name, search across ALL floors so owners don't miss Room 304 while viewing 1st floor
  const visibleFloors = useMemo(() => {
    if (hasSearchQuery || selectedFloorId === 'ALL') return safeFloors;
    const match = safeFloors.find((f) => f.id === selectedFloorId);
    return match ? [match] : safeFloors;
  }, [safeFloors, selectedFloorId, hasSearchQuery]);

  const visibleRoomsWithMatchingBeds = useMemo(() => {
    return visibleFloors.map((floor) => {
      const floorRooms: readonly BedMapRoomItem[] = Array.isArray(floor.rooms) ? floor.rooms : [];
      const items = floorRooms
        .map((room) => {
          if (room.roomCategory === 'MANAGEMENT') {
            if (statusFilter !== 'ALL') return null;
            if (hasSearchQuery) {
              const q = searchQuery.trim().toLowerCase();
              const noteMatch = (room.managementNote || '').toLowerCase().includes(q);
              const purposeMatch = formatManagementPurposeLabel(room.managementPurpose)
                .toLowerCase()
                .includes(q);
              const roomMatch =
                room.roomNumber.toLowerCase().includes(q) ||
                `room ${room.roomNumber}`.toLowerCase().includes(q) ||
                'management'.includes(q);
              if (!roomMatch && !noteMatch && !purposeMatch) return null;
            }
            return {
              room,
              filteredBeds: [] as BedMapBedItem[],
              matchedBedIds: new Set<number>(),
            };
          }

          const roomBeds: readonly BedMapBedItem[] = Array.isArray(room.beds) ? room.beds : [];
          const statusMatchedBeds =
            statusFilter === 'ALL'
              ? roomBeds
              : roomBeds.filter((b) => b.status === statusFilter);

          if (!hasSearchQuery) {
            return {
              room,
              filteredBeds: statusMatchedBeds,
              matchedBedIds: new Set<number>(),
            };
          }

          let roomMatched = false;
          const matchingBedIds = new Set<number>();
          for (const bed of statusMatchedBeds) {
            const res = matchesRoomOrStudentQuery({
              query: searchQuery,
              roomNumber: room.roomNumber,
              bedLabel: bed.bedLabel,
              tenantName: bed.tenant?.name,
              tenantPhone: bed.tenant?.phone,
            });
            if (res.roomMatch) roomMatched = true;
            if (res.bedMatch) matchingBedIds.add(bed.id);
          }

          // Edge case: room has 0 beds matching current status filter, still check room number match if statusFilter === 'ALL'
          if (statusMatchedBeds.length === 0 && statusFilter === 'ALL') {
            const res = matchesRoomOrStudentQuery({
              query: searchQuery,
              roomNumber: room.roomNumber,
              bedLabel: '',
            });
            roomMatched = res.roomMatch;
          }

          const finalBeds = roomMatched
            ? statusMatchedBeds
            : statusMatchedBeds.filter((b) => matchingBedIds.has(b.id));

          const includeRoom = roomMatched || matchingBedIds.size > 0;
          return includeRoom
            ? { room, filteredBeds: finalBeds, matchedBedIds: matchingBedIds }
            : null;
        })
        .filter(
          (
            entry
          ): entry is {
            room: BedMapRoomItem;
            filteredBeds: BedMapBedItem[];
            matchedBedIds: Set<number>;
          } => entry !== null && (statusFilter === 'ALL' || entry.filteredBeds.length > 0)
        );
      return { floor, items };
    });
  }, [visibleFloors, statusFilter, searchQuery, hasSearchQuery]);

  const totalMatchingRooms = visibleRoomsWithMatchingBeds.reduce(
    (sum, group) => sum + group.items.length,
    0
  );

  const preferredFloorForAdd =
    selectedFloorId !== 'ALL' ? selectedFloorId : floors[0]?.id;

  const showExistingStudentShortcut =
    canManageHostel &&
    liveCounts.occupied === 0 &&
    liveCounts.totalBeds > 0 &&
    !dismissedShortcutPropIds.includes(activeProperty.id);

  return (
    <section
      id="bed-map"
      className="pg-card-static relative p-3.5 sm:p-5"
    >
      {/* Top Bar + View Toggle + Accessible Quick-Add Menu */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-lg font-bold tracking-tight text-slate-950 sm:text-xl dark:text-white">
              {copy.sectionTitle}
            </h2>
            <span className="hidden rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-[#065F46] sm:inline-flex dark:border-emerald-400/35 dark:text-emerald-400">
              {activeProperty.name}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
            {copy.tapBedHint}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {/* Blocks | List compact switcher */}
          <div
            role="group"
            aria-label="Room layout mode"
            className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-700/80 dark:bg-[#050A14]"
          >
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-pressed={viewMode === 'grid'}
              className={`inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:min-h-[36px] ${
                viewMode === 'grid'
                  ? 'bg-white text-[#065F46] shadow-xs dark:bg-emerald-600 dark:text-white'
                  : 'text-slate-700 hover:text-slate-950 dark:text-slate-200 dark:hover:text-white'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.blocksView}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              aria-pressed={viewMode === 'list'}
              className={`inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:min-h-[36px] ${
                viewMode === 'list'
                  ? 'bg-white text-[#065F46] shadow-xs dark:bg-emerald-600 dark:text-white'
                  : 'text-slate-700 hover:text-slate-950 dark:text-slate-200 dark:hover:text-white'
              }`}
            >
              <ListIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.listView}</span>
            </button>
          </div>

          {/* Mobile/Tablet Quick-Add Accessible Menu */}
          <div className="relative md:hidden" ref={mobileAddMenuRef}>
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={mobileAddMenuOpen}
              onClick={() => setMobileAddMenuOpen((open) => !open)}
              className="pg-btn-primary min-h-[44px] gap-1 px-3 py-2 text-xs"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{copy.addMenuLabel.replace(/^\+\s*/, '')}</span>
            </button>

            {mobileAddMenuOpen && (
              <div
                role="menu"
                aria-label="Add room, floor, or edit hostel"
                className="pg-modal-panel absolute top-12 right-0 z-40 w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xl dark:border-slate-700/80 dark:bg-[#0B1220]"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMobileAddMenuOpen(false);
                    onOpenAddRoom(preferredFloorForAdd);
                  }}
                  className="flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-semibold text-slate-900 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-slate-100 dark:hover:bg-white/10"
                >
                  <BedDouble className="h-4 w-4 text-[#065F46] dark:text-emerald-400" aria-hidden="true" />
                  <span>{copy.addRoom}</span>
                </button>
                {onOpenBulkAddRooms && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMobileAddMenuOpen(false);
                      onOpenBulkAddRooms();
                    }}
                    className="flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-semibold text-emerald-800 hover:bg-emerald-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-emerald-300 dark:hover:bg-emerald-950/50"
                  >
                    <Layers className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    <span>{copy.bulkAddRooms}</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMobileAddMenuOpen(false);
                    onOpenAddFloor();
                  }}
                  className="flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-semibold text-slate-900 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-slate-100 dark:hover:bg-white/10"
                >
                  <Layers className="h-4 w-4 text-[#065F46] dark:text-emerald-400" aria-hidden="true" />
                  <span>{copy.addFloor}</span>
                </button>
                {canManageHostel && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMobileAddMenuOpen(false);
                      onOpenEditHostel();
                    }}
                    className="flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-semibold text-slate-900 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-slate-100 dark:hover:bg-white/10"
                  >
                    <Pencil className="h-4 w-4 text-slate-600 dark:text-slate-300" aria-hidden="true" />
                    <span>{copy.editHostel}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Desktop Quick Actions */}
          <div className="hidden items-center gap-2 md:flex">
            {canManageHostel && (
              <button
                type="button"
                onClick={onOpenEditHostel}
                className="pg-btn-secondary min-h-[38px] gap-1.5 px-3 py-1.5 text-xs"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{copy.editHostel}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenAddFloor}
              className="pg-btn-secondary min-h-[38px] gap-1.5 px-3 py-1.5 text-xs"
            >
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.addFloor}</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenAddRoom(preferredFloorForAdd)}
              className="pg-btn-secondary min-h-[38px] gap-1.5 px-3 py-1.5 text-xs"
            >
              <BedDouble className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.addRoom}</span>
            </button>
            {onOpenBulkAddRooms && (
              <button
                type="button"
                onClick={onOpenBulkAddRooms}
                className="pg-btn-primary min-h-[38px] gap-1.5 px-3.5 py-1.5 text-xs"
              >
                <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{copy.bulkAddRooms}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Existing-Student Shortcut when all beds are empty */}
      {showExistingStudentShortcut && (
        <div className="mt-3 flex flex-col gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-3 sm:flex-row sm:items-center sm:justify-between dark:border-emerald-400/30 dark:bg-emerald-500/15">
          <div className="flex min-w-0 items-start justify-between gap-2 sm:items-center">
            <div className="flex min-w-0 items-start gap-2 sm:items-center">
              <UserPlus className="mt-0.5 h-4 w-4 shrink-0 text-[#065F46] sm:mt-0 dark:text-emerald-400" aria-hidden="true" />
              <p className="text-xs leading-relaxed font-medium text-slate-900 dark:text-slate-100">
                {copy.existingShortcutTitle}
              </p>
            </div>
            <button
              type="button"
              aria-label={copy.dismissShortcut}
              onClick={() => setDismissedShortcutPropIds((ids) => [...ids, activeProperty.id])}
              className="-mt-1 -mr-1 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:hidden dark:text-slate-300"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Link
              to={`/dashboard/tenants?new=1&propertyId=${activeProperty.id}`}
              className="pg-btn-primary min-h-[44px] w-full gap-1.5 px-3.5 py-2 text-xs sm:min-h-[40px] sm:w-auto"
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copy.existingShortcutAction}</span>
            </Link>
            <button
              type="button"
              aria-label={copy.dismissShortcut}
              onClick={() => setDismissedShortcutPropIds((ids) => [...ids, activeProperty.id])}
              className="hidden h-10 w-10 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:inline-flex dark:text-slate-300 dark:hover:bg-white/10"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Compact Property Switcher Pills (for multi-hostel owners) */}
      {allProperties.length > 1 && (
        <div className="mt-3 flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
          {allProperties.map((p) => {
            const active = p.id === activeProperty.id;
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectProperty(p.id)}
                className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:min-h-[36px] ${
                  active
                    ? 'border-[#065F46] bg-emerald-500/12 text-[#065F46] dark:border-emerald-400 dark:bg-emerald-500/20 dark:text-emerald-400'
                    : 'border-slate-200 text-slate-800 hover:border-slate-300 dark:border-slate-700/80 dark:bg-[#050A14] dark:text-slate-100'
                }`}
              >
                <span className="max-w-[140px] truncate">{p.name}</span>
                <span className="font-mono text-[11px] opacity-90">({p.stats.vacantBeds})</span>
              </button>
            );
          })}
        </div>
      )}

      {/* 4 Compact Summary Pills */}
      <div className="mt-3 grid grid-cols-4 gap-2">
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-2 py-2 text-center dark:border-slate-800 dark:bg-[#050A14]">
          <p className="font-mono text-base font-bold tabular-nums text-slate-950 dark:text-white">
            {liveCounts.totalRooms}
          </p>
          <p className="truncate text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            {copy.rooms}
          </p>
          {liveCounts.managementRooms > 0 && (
            <p className="truncate text-[10px] font-medium text-indigo-700 dark:text-indigo-300">
              {liveCounts.rentableRooms} Rent · {liveCounts.managementRooms} {copy.managementShort}
            </p>
          )}
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-2 py-2 text-center dark:border-slate-800 dark:bg-[#050A14]">
          <p className="font-mono text-base font-bold tabular-nums text-slate-950 dark:text-white">
            {liveCounts.totalBeds}
          </p>
          <p className="truncate text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            {copy.beds}
          </p>
        </div>
        <div className="rounded-xl border border-sky-300 bg-sky-50 px-2 py-2 text-center dark:border-sky-400/35 dark:bg-sky-950/35">
          <p className="font-mono text-base font-bold tabular-nums text-sky-900 dark:text-sky-200">
            {liveCounts.occupied}
          </p>
          <p className="truncate text-[11px] font-semibold text-sky-900 dark:text-sky-200">
            {copy.busy}
          </p>
        </div>
        <div className="rounded-xl border border-emerald-400 bg-emerald-50 px-2 py-2 text-center dark:border-emerald-400/45 dark:bg-emerald-950/40">
          <p className="font-mono text-base font-bold tabular-nums text-emerald-900 dark:text-emerald-300">
            {liveCounts.vacant}
          </p>
          <p className="truncate text-[11px] font-semibold text-emerald-900 dark:text-emerald-200">
            {copy.free}
          </p>
        </div>
      </div>

      {/* Sticky Search + Floor Tabs + Status Filters Dock */}
      <div className="sticky top-[62px] z-20 -mx-3.5 mt-3 space-y-2 border-y border-slate-200 bg-white/95 px-3.5 py-2.5 backdrop-blur-md sm:-mx-5 sm:top-[68px] sm:px-5 dark:border-slate-800 dark:bg-[#030712]/95">
        {/* Search bar: Room # & Student Name */}
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-3.5 h-4 w-4 text-slate-500 dark:text-slate-300"
            aria-hidden="true"
          />
          <input
            type="text"
            inputMode="search"
            enterKeyHint="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={copy.searchPlaceholder}
            aria-label={copy.searchPlaceholder}
            className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pr-12 pl-10 text-sm text-slate-950 placeholder:text-slate-500 focus-visible:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-slate-700/80 dark:bg-[#050A14] dark:text-white dark:placeholder:text-slate-400"
          />
          {hasSearchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label={copy.clearSearch}
              className="absolute right-1 inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200/70 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {hasSearchQuery && floors.length > 1 && (
          <p className="text-[11px] font-medium text-[#065F46] dark:text-emerald-400">
            {copy.searchingAllFloors}
          </p>
        )}

        {/* Horizontal Floor Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {safeFloors.map((floor) => {
            const fRooms: readonly BedMapRoomItem[] = Array.isArray(floor.rooms) ? floor.rooms : [];
            const emptyOnFloor = fRooms.reduce((s, r) => {
              if (r.roomCategory === 'MANAGEMENT') return s;
              const rBeds: readonly BedMapBedItem[] = Array.isArray(r.beds) ? r.beds : [];
              return s + rBeds.filter((b) => b.status === 'VACANT').length;
            }, 0);
            const isSelected = !hasSearchQuery && selectedFloorId === floor.id;
            return (
              <button
                key={floor.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => {
                  setSearchQuery('');
                  setSelectedFloorId(floor.id);
                }}
                className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:min-h-[38px] ${
                  isSelected
                    ? 'border-[#065F46] bg-[#065F46] text-white'
                    : 'border-slate-200 bg-white text-slate-900 hover:border-slate-300 dark:border-slate-700/80 dark:bg-[#0B1220] dark:text-slate-100'
                }`}
              >
                <span>{formatShortOrdinalFloor(floor.floorNumber, floor.name)}</span>
                <span aria-hidden="true" className="opacity-75">•</span>
                <span className="font-mono tabular-nums">{emptyOnFloor}</span>
              </button>
            );
          })}

          {floors.length > 1 && (
            <button
              type="button"
              aria-pressed={!hasSearchQuery && selectedFloorId === 'ALL'}
              onClick={() => setSelectedFloorId('ALL')}
              className={`inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:min-h-[38px] ${
                !hasSearchQuery && selectedFloorId === 'ALL'
                  ? 'border-[#065F46] bg-[#065F46] text-white'
                  : 'border-slate-200 bg-white text-slate-900 hover:border-slate-300 dark:border-slate-700/80 dark:bg-[#0B1220] dark:text-slate-100'
              }`}
            >
              <span>{copy.allFloors}</span>
              <span className="font-mono tabular-nums">({liveCounts.totalRooms})</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenAddFloor}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full border border-dashed border-emerald-500/60 bg-emerald-500/8 px-3.5 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:min-h-[38px] dark:border-emerald-400/50 dark:bg-emerald-500/15 dark:text-emerald-400"
          >
            {copy.addFloor}
          </button>
        </div>

        {/* Horizontally Scrollable Status Filter Chips + Right-Edge Scroll Cue */}
        <div className="relative">
          <div
            ref={filterStripRef}
            onScroll={updateFilterScrollCue}
            className="flex items-center gap-1.5 overflow-x-auto pr-7 no-scrollbar"
          >
            {(
              [
                { key: 'ALL', label: copy.filterAll, count: liveCounts.totalBeds, dot: 'bg-slate-600 dark:bg-slate-300', Icon: LayoutGrid },
                { key: 'VACANT', label: copy.filterVacant, count: liveCounts.vacant, dot: 'bg-emerald-500', Icon: CheckCircle2 },
                { key: 'OCCUPIED', label: copy.filterOccupied, count: liveCounts.occupied, dot: 'bg-sky-500', Icon: User },
                { key: 'RESERVED', label: copy.filterReserved, count: liveCounts.reserved, dot: 'bg-amber-500', Icon: Clock },
                { key: 'MAINTENANCE', label: copy.filterMaintenance, count: liveCounts.maintenance, dot: 'bg-rose-500', Icon: Wrench },
              ] as const
            ).map(({ key, label, count, dot, Icon }) => {
              const active = statusFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(key)}
                  className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:min-h-[36px] ${
                    active
                      ? 'border-[#065F46] bg-emerald-500/12 text-[#065F46] dark:border-emerald-400 dark:bg-emerald-500/22 dark:text-emerald-400'
                      : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-700/80 dark:bg-[#0B1220] dark:text-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 opacity-85" aria-hidden="true" />
                  {key !== 'ALL' && <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} aria-hidden="true" />}
                  <span>{label}</span>
                  <span className="font-mono text-[11px] tabular-nums opacity-90">{count}</span>
                </button>
              );
            })}
          </div>

          {filtersScrollableRight && (
            <button
              type="button"
              aria-label={copy.scrollFiltersMore}
              onClick={() => {
                filterStripRef.current?.scrollBy({ left: 140, behavior: 'smooth' });
              }}
              className="absolute top-0 right-0 flex h-full w-9 items-center justify-end bg-gradient-to-l from-white via-white/95 to-transparent pr-1 text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:from-[#030712] dark:via-[#030712]/95 dark:text-slate-200"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Rooms & Compact Bed Grid */}
      <div className="mt-4 space-y-4">
        {floors.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center dark:border-slate-700">
            <p className="text-sm text-slate-700 dark:text-slate-200">
              No floors added yet. Tap &quot;{copy.addFloor}&quot; to begin mapping rooms.
            </p>
          </div>
        ) : totalMatchingRooms === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 p-6 text-center dark:border-slate-700">
            <p className="text-sm text-slate-700 dark:text-slate-200">{copy.noMatchingBeds}</p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setStatusFilter('ALL');
              }}
              className="pg-btn-primary mt-3 min-h-[44px] px-4 py-2 text-xs"
            >
              {copy.resetFilter}
            </button>
          </div>
        ) : (
          visibleRoomsWithMatchingBeds.map(({ floor, items }) => {
            if (items.length === 0 && (statusFilter !== 'ALL' || hasSearchQuery)) return null;
            return (
              <div key={floor.id} className="space-y-2.5">
                {(selectedFloorId === 'ALL' || hasSearchQuery) && (
                  <div className="flex items-center justify-between px-1">
                    <h3 className="font-display text-sm font-semibold text-slate-800 dark:text-slate-100">
                      {floor.name}
                    </h3>
                    <span className="text-xs font-medium text-slate-600 tabular-nums dark:text-slate-300">
                      {items.length} {copy.rooms}
                    </span>
                  </div>
                )}

                {floor.rooms.length === 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-slate-300 p-4 dark:border-slate-700">
                    <p className="text-sm text-slate-700 dark:text-slate-200">
                      No rooms on {floor.name} yet.
                    </p>
                    <button
                      type="button"
                      onClick={() => onOpenAddRoom(floor.id)}
                      className="pg-btn-primary min-h-[44px] px-3.5 py-2 text-xs"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{copy.addRoom}</span>
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {items.map(({ room, filteredBeds, matchedBedIds }) => {
                      const isManagement = room.roomCategory === 'MANAGEMENT';
                      const safeBeds: readonly BedMapBedItem[] = Array.isArray(room.beds) ? room.beds : [];
                      const freeCount = isManagement
                        ? 0
                        : safeBeds.filter((b) => b.status === 'VACANT').length;
                      const menuOpen = openRoomMenuId === room.id;
                      const gridColsClass =
                        safeBeds.length <= 2
                          ? 'grid-cols-2'
                          : safeBeds.length === 4
                            ? 'grid-cols-2 sm:grid-cols-2'
                            : 'grid-cols-3';

                      return (
                        <article
                          key={room.id}
                          className={`relative rounded-2xl border p-3 transition-colors ${
                            isManagement
                              ? 'border-indigo-300/75 bg-indigo-50/45 dark:border-indigo-500/35 dark:bg-indigo-950/20'
                              : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0B1220]'
                          }`}
                        >
                          {/* Compact 1-Row Room Header with WCAG AA Contrast */}
                          <div className="flex items-center justify-between gap-1.5 pb-2.5">
                            <div className="min-w-0">
                              <div className="flex items-baseline gap-1 whitespace-nowrap">
                                <span className="font-mono text-[13px] font-bold text-slate-950 whitespace-nowrap dark:text-white">
                                  Room {room.roomNumber}
                                </span>
                                {!isManagement && (
                                  <span className="font-mono text-[11px] font-semibold text-slate-700 whitespace-nowrap dark:text-slate-200">
                                    · {formatCompactRupee(room.rentPerBed)}
                                  </span>
                                )}
                              </div>
                              <p className="truncate text-[11px] font-medium text-slate-600 dark:text-slate-300">
                                {isManagement
                                  ? formatManagementPurposeLabel(room.managementPurpose)
                                  : `${room.roomType} · ${room.isAc ? 'AC' : 'Non-AC'}`}
                              </p>
                            </div>

                            <div
                              className="relative flex shrink-0 items-center gap-1"
                              ref={menuOpen ? roomMenuWrapRef : undefined}
                            >
                              {isManagement ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/15 px-2 py-0.5 text-[11px] font-bold text-indigo-800 dark:text-indigo-200">
                                  <Shield className="h-3 w-3" aria-hidden="true" />
                                  {copy.managementShort}
                                </span>
                              ) : (
                                <span
                                  className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                                    freeCount > 0
                                      ? 'bg-emerald-500/20 text-emerald-900 dark:text-emerald-200'
                                      : 'bg-slate-200 text-slate-800 dark:bg-white/15 dark:text-slate-100'
                                  }`}
                                >
                                  {freeCount} {copy.free}
                                </span>
                              )}

                              <button
                                type="button"
                                aria-label={`Room ${room.roomNumber} actions`}
                                aria-expanded={menuOpen}
                                onClick={() => setOpenRoomMenuId(menuOpen ? null : room.id)}
                                className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:h-9 sm:w-9 dark:text-slate-200 dark:hover:bg-white/10 dark:hover:text-white"
                              >
                                <MoreVertical className="h-4 w-4" aria-hidden="true" />
                              </button>

                              {menuOpen && (
                                <div
                                  role="menu"
                                  className="pg-modal-panel absolute top-11 right-0 z-30 w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700/80 dark:bg-[#0B1220]"
                                >
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenRoomMenuId(null);
                                      onOpenEditRoom(room);
                                    }}
                                    className="flex min-h-[44px] w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-800 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-slate-100 dark:hover:bg-white/10"
                                  >
                                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>
                                      {isManagement
                                        ? copy.editRoom
                                        : `${copy.editRoom} (${formatINR(room.rentPerBed)})`}
                                    </span>
                                  </button>
                                  {!isManagement && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenRoomMenuId(null);
                                        onOpenRoomCapacity(room);
                                      }}
                                      className="flex min-h-[44px] w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-800 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-slate-100 dark:hover:bg-white/10"
                                    >
                                      <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>{copy.setCapacity} ({room.capacity})</span>
                                    </button>
                                  )}
                                  {!isManagement && onOpenRearrangeRoom && safeBeds.length >= 2 && room.occupiedBeds >= 1 && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenRoomMenuId(null);
                                        onOpenRearrangeRoom(room);
                                      }}
                                      className="flex min-h-[44px] w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-sky-800 hover:bg-sky-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 dark:text-sky-300 dark:hover:bg-sky-950/50"
                                    >
                                      <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>{copy.rearrangeBeds}</span>
                                    </button>
                                  )}
                                  {onOpenConvertRoomType && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenRoomMenuId(null);
                                        onOpenConvertRoomType(room);
                                      }}
                                      className="flex min-h-[44px] w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-indigo-700 hover:bg-indigo-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-indigo-300 dark:hover:bg-indigo-950/50"
                                    >
                                      <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>
                                        {isManagement
                                          ? copy.convertToRentable
                                          : copy.markAsManagement}
                                      </span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Management Room Non-Billable Placeholder OR Bed Blocks / List */}
                          {isManagement ? (
                            <div className="flex min-h-[88px] flex-col justify-between rounded-xl border border-indigo-300/60 bg-white/80 p-3 dark:border-indigo-500/30 dark:bg-slate-900/65">
                              <div className="flex items-start gap-2">
                                <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
                                  <Shield className="h-4 w-4" aria-hidden="true" />
                                </span>
                                <div className="min-w-0">
                                  <p className="truncate text-xs font-bold text-indigo-950 dark:text-indigo-100">
                                    {copy.managementBadge} · {formatManagementPurposeLabel(room.managementPurpose)}
                                  </p>
                                  {room.managementNote && (
                                    <p className="mt-0.5 truncate text-[11px] font-medium text-slate-700 dark:text-slate-300">
                                      {room.managementNote}
                                    </p>
                                  )}
                                </div>
                              </div>
                              <p className="mt-2 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                                {copy.nonBillableHint}
                              </p>
                            </div>
                          ) : viewMode === 'grid' ? (
                            <div className={`grid ${gridColsClass} gap-1.5`}>
                              {filteredBeds.map((bed, idx) => {
                                const st = TILE_STYLES[bed.status];
                                const shortLabel = formatCompactBedCode(bed.bedLabel, idx);
                                const isSearchHit = hasSearchQuery && matchedBedIds.has(bed.id);
                                const { StatusIcon } = st;
                                return (
                                  <button
                                    key={bed.id}
                                    type="button"
                                    aria-label={buildBedTileAriaLabel({
                                      roomNumber: room.roomNumber,
                                      bedLabel: bed.bedLabel,
                                      status: bed.status,
                                      tenantName: bed.tenant?.name,
                                      copy,
                                    })}
                                    onClick={() => onSelectBed(bed, room)}
                                    className={`flex min-h-[78px] flex-col justify-between rounded-xl border p-2 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 active:scale-[0.97] dark:focus-visible:ring-emerald-400 dark:focus-visible:ring-offset-[#0E1B24] ${st.card} ${
                                      isSearchHit ? 'ring-2 ring-cyan-400 shadow-sm' : ''
                                    }`}
                                  >
                                    <div className="flex w-full items-center justify-between gap-1">
                                      <span className="font-mono text-xs font-bold tabular-nums">
                                        {shortLabel}
                                      </span>
                                      <span className="inline-flex items-center gap-1">
                                        <StatusIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
                                        <span className={`h-2 w-2 shrink-0 rounded-full ${st.dot}`} aria-hidden="true" />
                                      </span>
                                    </div>
                                    <div className="min-w-0">
                                      {bed.tenant ? (
                                        <>
                                          <p className={`truncate text-xs font-semibold ${st.badgeText}`}>
                                            {getResidentFirstName(bed.tenant.name)}
                                          </p>
                                          <p className="text-[10px] font-medium text-sky-900/90 dark:text-sky-200/90">
                                            {bed.tenant.status === 'NOTICE' ? copy.noticeShort : copy.statusOccupiedText}
                                          </p>
                                        </>
                                      ) : bed.status === 'VACANT' ? (
                                        <>
                                          <p className={`text-xs font-semibold ${st.badgeText}`}>
                                            {copy.addShort}
                                          </p>
                                          <p className="text-[10px] font-medium text-emerald-900/85 dark:text-emerald-200/90">
                                            {copy.statusVacantText}
                                          </p>
                                        </>
                                      ) : bed.status === 'RESERVED' ? (
                                        <p className={`text-xs font-semibold ${st.badgeText}`}>
                                          {copy.holdShort}
                                        </p>
                                      ) : (
                                        <p className={`text-xs font-semibold ${st.badgeText}`}>
                                          {copy.fixShort}
                                        </p>
                                      )}
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          ) : (
                            <div className="space-y-1.5">
                              {filteredBeds.map((bed) => {
                                const st = TILE_STYLES[bed.status];
                                const isSearchHit = hasSearchQuery && matchedBedIds.has(bed.id);
                                const { StatusIcon } = st;
                                return (
                                  <button
                                    key={bed.id}
                                    type="button"
                                    aria-label={buildBedTileAriaLabel({
                                      roomNumber: room.roomNumber,
                                      bedLabel: bed.bedLabel,
                                      status: bed.status,
                                      tenantName: bed.tenant?.name,
                                      copy,
                                    })}
                                    onClick={() => onSelectBed(bed, room)}
                                    className={`flex min-h-[48px] w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 dark:focus-visible:ring-emerald-400 dark:focus-visible:ring-offset-[#0E1B24] ${st.card} ${
                                      isSearchHit ? 'ring-2 ring-cyan-400 shadow-sm' : ''
                                    }`}
                                  >
                                    <div className="flex min-w-0 items-center gap-2">
                                      <StatusIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${st.dot}`} aria-hidden="true" />
                                      <div className="min-w-0">
                                        <span className="font-mono font-bold">{bed.bedLabel}</span>
                                        <span className="ml-2 truncate font-medium">
                                          {bed.tenant
                                            ? `${formatTitleCase(bed.tenant.name)} (${copy.statusOccupiedText})`
                                            : bed.status === 'VACANT'
                                              ? copy.statusVacantText
                                              : bed.status === 'RESERVED'
                                                ? copy.statusHoldText
                                                : copy.statusFixText}
                                        </span>
                                      </div>
                                    </div>
                                    <ChevronRight className="h-4 w-4 shrink-0 opacity-75" aria-hidden="true" />
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
