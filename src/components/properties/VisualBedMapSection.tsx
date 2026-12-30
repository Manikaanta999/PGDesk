import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BedDouble,
  ChevronRight,
  Layers,
  LayoutGrid,
  List as ListIcon,
  MoreVertical,
  Pencil,
  Plus,
  X,
} from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';
import {
  formatCompactBedCode,
  formatCompactRupee,
  formatShortOrdinalFloor,
  getBedMapCopy,
  getResidentFirstName,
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
  roomNumber: string;
  roomType: 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'DORM';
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
  stats: {
    totalRooms: number;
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
  onOpenEditRoom: (room: BedMapRoomItem) => void;
  onOpenRoomCapacity: (room: BedMapRoomItem) => void;
  onSelectBed: (bed: BedMapBedItem, room: BedMapRoomItem) => void;
}

const TILE_STYLES: Record<
  BedMapBedItem['status'],
  { card: string; dot: string; stateText: string }
> = {
  VACANT: {
    card: 'border-emerald-300/85 bg-emerald-50/75 text-emerald-950 hover:border-emerald-500 dark:border-emerald-500/35 dark:bg-emerald-950/35 dark:text-emerald-100',
    dot: 'bg-emerald-500',
    stateText: 'text-emerald-700 dark:text-emerald-400',
  },
  OCCUPIED: {
    card: 'border-sky-300/85 bg-sky-50/75 text-sky-950 hover:border-sky-500 dark:border-sky-500/35 dark:bg-sky-950/35 dark:text-sky-100',
    dot: 'bg-sky-500',
    stateText: 'text-sky-700 dark:text-sky-300',
  },
  RESERVED: {
    card: 'border-amber-300/85 bg-amber-50/75 text-amber-950 hover:border-amber-500 dark:border-amber-500/35 dark:bg-amber-950/35 dark:text-amber-100',
    dot: 'bg-amber-500',
    stateText: 'text-amber-700 dark:text-amber-300',
  },
  MAINTENANCE: {
    card: 'border-rose-300/85 bg-rose-50/75 text-rose-950 hover:border-rose-500 dark:border-rose-500/35 dark:bg-rose-950/35 dark:text-rose-100',
    dot: 'bg-rose-500',
    stateText: 'text-rose-700 dark:text-rose-300',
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
  onOpenEditRoom,
  onOpenRoomCapacity,
  onSelectBed,
}: VisualBedMapSectionProps) {
  const { language } = useLanguage();
  const copy = getBedMapCopy(language);

  const [selectedFloorId, setSelectedFloorId] = useState<'ALL' | number>('ALL');
  const [statusFilter, setStatusFilter] = useState<BedStatusFilter>('ALL');
  const [viewMode, setViewMode] = useState<BedMapViewMode>('grid');
  const [openRoomMenuId, setOpenRoomMenuId] = useState<number | null>(null);
  const [fabOpen, setFabOpen] = useState(false);

  const roomMenuWrapRef = useRef<HTMLDivElement | null>(null);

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
    if (openRoomMenuId === null) return;
    const handleOutside = (e: MouseEvent) => {
      if (roomMenuWrapRef.current && !roomMenuWrapRef.current.contains(e.target as Node)) {
        setOpenRoomMenuId(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenRoomMenuId(null);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [openRoomMenuId]);

  const liveCounts = useMemo(() => {
    let totalRooms = 0;
    let totalBeds = 0;
    let vacant = 0;
    let occupied = 0;
    let reserved = 0;
    let maintenance = 0;

    for (const f of floors) {
      totalRooms += f.rooms.length;
      for (const r of f.rooms) {
        for (const b of r.beds) {
          totalBeds += 1;
          if (b.status === 'VACANT') vacant += 1;
          else if (b.status === 'OCCUPIED') occupied += 1;
          else if (b.status === 'RESERVED') reserved += 1;
          else maintenance += 1;
        }
      }
    }

    return { totalRooms, totalBeds, vacant, occupied, reserved, maintenance };
  }, [floors]);

  const visibleFloors = useMemo(() => {
    if (selectedFloorId === 'ALL') return floors;
    const match = floors.find((f) => f.id === selectedFloorId);
    return match ? [match] : floors;
  }, [floors, selectedFloorId]);

  const visibleRoomsWithMatchingBeds = useMemo(() => {
    return visibleFloors.map((floor) => {
      const filteredRooms = floor.rooms
        .map((room) => {
          const filteredBeds =
            statusFilter === 'ALL'
              ? room.beds
              : room.beds.filter((b) => b.status === statusFilter);
          return { room, filteredBeds };
        })
        .filter(({ filteredBeds }) => statusFilter === 'ALL' || filteredBeds.length > 0);
      return { floor, items: filteredRooms };
    });
  }, [visibleFloors, statusFilter]);

  const totalMatchingRooms = visibleRoomsWithMatchingBeds.reduce(
    (sum, group) => sum + group.items.length,
    0
  );

  const preferredFloorForAdd =
    selectedFloorId !== 'ALL' ? selectedFloorId : floors[0]?.id;

  return (
    <>
    <section
      id="bed-map"
      className="relative rounded-2xl border border-slate-200/80 bg-white/85 p-3.5 shadow-xs backdrop-blur-xl sm:p-5 dark:border-white/10 dark:bg-[#071118]/92"
    >
      {/* Top Bar + Hostel Switcher + Grid/List Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-lg font-bold tracking-tight text-slate-900 sm:text-xl dark:text-white">
              {copy.sectionTitle}
            </h2>
            <span className="hidden rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-[#065F46] sm:inline-flex dark:text-emerald-300">
              {activeProperty.name}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {copy.tapBedHint}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {/* Blocks | List compact switcher */}
          <div
            role="group"
            aria-label="Room layout mode"
            className="inline-flex rounded-xl border border-slate-200 bg-slate-100/80 p-0.5 dark:border-white/10 dark:bg-[#0E1B24]"
          >
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-pressed={viewMode === 'grid'}
              className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                viewMode === 'grid'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-emerald-500 dark:text-slate-950'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>{copy.blocksView}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              aria-pressed={viewMode === 'list'}
              className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                viewMode === 'list'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-emerald-500 dark:text-slate-950'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
              }`}
            >
              <ListIcon className="h-3.5 w-3.5" />
              <span>{copy.listView}</span>
            </button>
          </div>

          {/* Desktop Quick Actions */}
          <div className="hidden items-center gap-2 md:flex">
            {canManageHostel && (
              <button
                type="button"
                onClick={onOpenEditHostel}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-[#0E1B24] dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Pencil className="h-3.5 w-3.5" />
                <span>{copy.editHostel}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenAddFloor}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-[#0E1B24] dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Layers className="h-3.5 w-3.5" />
              <span>{copy.addFloor}</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenAddRoom(preferredFloorForAdd)}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[#065F46] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#064E3B] dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400"
            >
              <BedDouble className="h-3.5 w-3.5" />
              <span>{copy.addRoom}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Compact Property Switcher Pills (for multi-hostel owners without vertical scrolling) */}
      {allProperties.length > 1 && (
        <div className="mt-3 flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
          {allProperties.map((p) => {
            const active = p.id === activeProperty.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onSelectProperty(p.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                  active
                    ? 'border-[#065F46] bg-[#065F46]/10 text-[#065F46] dark:border-emerald-500/60 dark:bg-emerald-500/15 dark:text-emerald-300'
                    : 'border-slate-200 text-slate-600 hover:border-slate-300 dark:border-white/10 dark:text-slate-300'
                }`}
              >
                <span className="max-w-[140px] truncate">{p.name}</span>
                <span className="font-mono text-[11px] opacity-80">({p.stats.vacantBeds})</span>
              </button>
            );
          })}
        </div>
      )}

      {/* 4 Compact Summary Pills */}
      <div className="mt-3 grid grid-cols-4 gap-2">
        <div className="rounded-xl border border-slate-200/80 bg-slate-50/80 px-2.5 py-2 text-center dark:border-white/10 dark:bg-[#0E1B24]">
          <p className="font-mono text-base font-bold tabular-nums text-slate-900 dark:text-white">
            {liveCounts.totalRooms}
          </p>
          <p className="truncate text-[11px] font-medium text-slate-500 dark:text-slate-400">
            {copy.rooms}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200/80 bg-slate-50/80 px-2.5 py-2 text-center dark:border-white/10 dark:bg-[#0E1B24]">
          <p className="font-mono text-base font-bold tabular-nums text-slate-900 dark:text-white">
            {liveCounts.totalBeds}
          </p>
          <p className="truncate text-[11px] font-medium text-slate-500 dark:text-slate-400">
            {copy.beds}
          </p>
        </div>
        <div className="rounded-xl border border-sky-200/80 bg-sky-50/70 px-2.5 py-2 text-center dark:border-sky-500/25 dark:bg-sky-950/30">
          <p className="font-mono text-base font-bold tabular-nums text-sky-700 dark:text-sky-300">
            {liveCounts.occupied}
          </p>
          <p className="truncate text-[11px] font-medium text-sky-700/80 dark:text-sky-300/80">
            {copy.busy}
          </p>
        </div>
        <div className="rounded-xl border border-emerald-300/80 bg-emerald-50/80 px-2.5 py-2 text-center dark:border-emerald-500/35 dark:bg-emerald-950/35">
          <p className="font-mono text-base font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {liveCounts.vacant}
          </p>
          <p className="truncate text-[11px] font-medium text-emerald-700/80 dark:text-emerald-300/90">
            {copy.free}
          </p>
        </div>
      </div>

      {/* Sticky Horizontal Floor Tabs */}
      <div className="sticky top-[62px] z-20 -mx-3.5 mt-3 border-y border-slate-200/70 bg-white/90 px-3.5 py-2 backdrop-blur-md sm:-mx-5 sm:px-5 dark:border-white/10 dark:bg-[#071118]/92">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {floors.map((floor) => {
            const emptyOnFloor = floor.rooms.reduce(
              (s, r) => s + r.beds.filter((b) => b.status === 'VACANT').length,
              0
            );
            const isSelected = selectedFloorId === floor.id;
            return (
              <button
                key={floor.id}
                type="button"
                onClick={() => setSelectedFloorId(floor.id)}
                className={`inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  isSelected
                    ? 'border-[#065F46] bg-[#065F46] text-white dark:border-emerald-400 dark:bg-emerald-500 dark:text-slate-950'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-white/10 dark:bg-[#0E1B24] dark:text-slate-200'
                }`}
              >
                <span>{formatShortOrdinalFloor(floor.floorNumber, floor.name)}</span>
                <span className="opacity-65">•</span>
                <span className="font-mono tabular-nums">{emptyOnFloor}</span>
              </button>
            );
          })}

          {floors.length > 1 && (
            <button
              type="button"
              onClick={() => setSelectedFloorId('ALL')}
              className={`inline-flex min-h-[38px] shrink-0 items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                selectedFloorId === 'ALL'
                  ? 'border-[#065F46] bg-[#065F46] text-white dark:border-emerald-400 dark:bg-emerald-500 dark:text-slate-950'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-white/10 dark:bg-[#0E1B24] dark:text-slate-300'
              }`}
            >
              <span>{copy.allFloors}</span>
              <span className="font-mono tabular-nums">({liveCounts.totalRooms})</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenAddFloor}
            className="inline-flex min-h-[38px] shrink-0 items-center gap-1 rounded-full border border-dashed border-emerald-500/50 bg-emerald-500/5 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-500/15 dark:text-emerald-300"
          >
            {copy.addFloor}
          </button>
        </div>

        {/* Tappable Status Filter Chips */}
        <div className="mt-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {(
            [
              { key: 'ALL', label: copy.filterAll, count: liveCounts.totalBeds, dot: 'bg-slate-400' },
              { key: 'VACANT', label: copy.filterVacant, count: liveCounts.vacant, dot: 'bg-emerald-500' },
              { key: 'OCCUPIED', label: copy.filterOccupied, count: liveCounts.occupied, dot: 'bg-sky-500' },
              { key: 'RESERVED', label: copy.filterReserved, count: liveCounts.reserved, dot: 'bg-amber-500' },
              { key: 'MAINTENANCE', label: copy.filterMaintenance, count: liveCounts.maintenance, dot: 'bg-rose-500' },
            ] as const
          ).map((chip) => {
            const active = statusFilter === chip.key;
            return (
              <button
                key={chip.key}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter(chip.key)}
                className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? 'border-slate-800 bg-slate-900 text-white dark:border-emerald-400/60 dark:bg-emerald-500/20 dark:text-emerald-200'
                    : 'border-slate-200/80 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:bg-[#0E1B24] dark:text-slate-300'
                }`}
              >
                {chip.key !== 'ALL' && <span className={`h-2 w-2 rounded-full ${chip.dot}`} />}
                <span>{chip.label}</span>
                <span className="font-mono text-[11px] tabular-nums opacity-80">{chip.count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Rooms & Compact Bed Grid */}
      <div className="mt-4 space-y-4">
        {floors.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center dark:border-white/15">
            <p className="text-sm text-slate-500 dark:text-slate-400">
              No floors added yet. Tap &quot;{copy.addFloor}&quot; to begin mapping rooms.
            </p>
          </div>
        ) : totalMatchingRooms === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 p-6 text-center dark:border-white/15">
            <p className="text-sm text-slate-600 dark:text-slate-300">{copy.noMatchingBeds}</p>
            <button
              type="button"
              onClick={() => setStatusFilter('ALL')}
              className="mt-3 inline-flex min-h-[40px] items-center rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white dark:bg-emerald-500 dark:text-slate-950"
            >
              {copy.resetFilter}
            </button>
          </div>
        ) : (
          visibleRoomsWithMatchingBeds.map(({ floor, items }) => {
            if (items.length === 0 && statusFilter !== 'ALL') return null;
            return (
              <div key={floor.id} className="space-y-2.5">
                {selectedFloorId === 'ALL' && (
                  <div className="flex items-center justify-between px-1">
                    <h3 className="font-display text-sm font-semibold text-slate-700 dark:text-slate-200">
                      {floor.name}
                    </h3>
                    <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
                      {floor.rooms.length} {copy.rooms}
                    </span>
                  </div>
                )}

                {floor.rooms.length === 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-slate-200 p-4 dark:border-white/10">
                    <p className="text-sm text-slate-600 dark:text-slate-300">
                      No rooms on {floor.name} yet.
                    </p>
                    <button
                      type="button"
                      onClick={() => onOpenAddRoom(floor.id)}
                      className="pg-btn-primary min-h-10 px-3 py-2 text-xs"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{copy.addRoom}</span>
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {items.map(({ room, filteredBeds }) => {
                      const freeCount = room.beds.filter((b) => b.status === 'VACANT').length;
                      const menuOpen = openRoomMenuId === room.id;
                      const gridColsClass =
                        room.beds.length <= 2
                          ? 'grid-cols-2'
                          : room.beds.length === 4
                            ? 'grid-cols-2 sm:grid-cols-2'
                            : 'grid-cols-3';

                      return (
                        <article
                          key={room.id}
                          className="relative rounded-2xl border border-slate-200/90 bg-white p-3 transition-colors dark:border-white/10 dark:bg-[#0E1B24]"
                        >
                          {/* Compact 1-Row Room Header */}
                          <div className="flex items-center justify-between gap-1.5 pb-2.5">
                            <div className="min-w-0">
                              <div className="flex items-baseline gap-1 whitespace-nowrap">
                                <span className="font-mono text-[13px] font-bold text-slate-900 whitespace-nowrap dark:text-white">
                                  Room {room.roomNumber}
                                </span>
                                <span className="font-mono text-[11px] font-semibold text-slate-500 whitespace-nowrap dark:text-slate-400">
                                  · {formatCompactRupee(room.rentPerBed)}
                                </span>
                              </div>
                              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                                {room.roomType} · {room.isAc ? 'AC' : 'Non-AC'}
                              </p>
                            </div>

                            <div
                              className="relative flex shrink-0 items-center gap-1"
                              ref={menuOpen ? roomMenuWrapRef : undefined}
                            >
                              <span
                                className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                                  freeCount > 0
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-slate-200/80 text-slate-600 dark:bg-white/10 dark:text-slate-300'
                                }`}
                              >
                                {freeCount} {copy.free}
                              </span>

                              <button
                                type="button"
                                aria-label={`Room ${room.roomNumber} actions`}
                                aria-expanded={menuOpen}
                                onClick={() => setOpenRoomMenuId(menuOpen ? null : room.id)}
                                className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                              >
                                <MoreVertical className="h-4 w-4" />
                              </button>

                              {menuOpen && (
                                <div
                                  role="menu"
                                  className="absolute top-10 right-0 z-30 w-44 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-white/15 dark:bg-[#071118]"
                                >
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenRoomMenuId(null);
                                      onOpenEditRoom(room);
                                    }}
                                    className="flex min-h-[40px] w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/10"
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                    <span>{copy.editRoom} ({formatINR(room.rentPerBed)})</span>
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenRoomMenuId(null);
                                      onOpenRoomCapacity(room);
                                    }}
                                    className="flex min-h-[40px] w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/10"
                                  >
                                    <Layers className="h-3.5 w-3.5" />
                                    <span>{copy.setCapacity} ({room.capacity})</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Compact Square Blocks View vs Detailed List View */}
                          {viewMode === 'grid' ? (
                            <div className={`grid ${gridColsClass} gap-1.5`}>
                              {filteredBeds.map((bed, idx) => {
                                const st = TILE_STYLES[bed.status];
                                const shortLabel = formatCompactBedCode(bed.bedLabel, idx);
                                return (
                                  <button
                                    key={bed.id}
                                    type="button"
                                    title={`${bed.bedLabel} · ${bed.tenant ? formatTitleCase(bed.tenant.name) : bed.status}`}
                                    onClick={() => onSelectBed(bed, room)}
                                    className={`flex min-h-[72px] flex-col justify-between rounded-xl border p-2 text-left transition-all active:scale-[0.97] ${st.card}`}
                                  >
                                    <div className="flex w-full items-center justify-between gap-1">
                                      <span className="font-mono text-xs font-bold tabular-nums">
                                        {shortLabel}
                                      </span>
                                      <span className={`h-2 w-2 shrink-0 rounded-full ${st.dot}`} />
                                    </div>
                                    <div className="min-w-0">
                                      {bed.tenant ? (
                                        <p className={`truncate text-xs font-semibold ${st.stateText}`}>
                                          {getResidentFirstName(bed.tenant.name)}
                                        </p>
                                      ) : bed.status === 'VACANT' ? (
                                        <p className={`text-xs font-semibold ${st.stateText}`}>
                                          {copy.addShort}
                                        </p>
                                      ) : bed.status === 'RESERVED' ? (
                                        <p className={`text-xs font-semibold ${st.stateText}`}>
                                          {copy.holdShort}
                                        </p>
                                      ) : (
                                        <p className={`text-xs font-semibold ${st.stateText}`}>
                                          {copy.fixShort}
                                        </p>
                                      )}
                                      {bed.tenant?.status === 'NOTICE' && (
                                        <span className="block truncate text-[10px] font-bold text-amber-600 dark:text-amber-400">
                                          {copy.noticeShort}
                                        </span>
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
                                return (
                                  <button
                                    key={bed.id}
                                    type="button"
                                    onClick={() => onSelectBed(bed, room)}
                                    className={`flex min-h-[44px] w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs ${st.card}`}
                                  >
                                    <div className="flex min-w-0 items-center gap-2">
                                      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${st.dot}`} />
                                      <div className="min-w-0">
                                        <span className="font-mono font-bold">{bed.bedLabel}</span>
                                        <span className="ml-2 truncate opacity-85">
                                          {bed.tenant
                                            ? formatTitleCase(bed.tenant.name)
                                            : bed.status === 'VACANT'
                                              ? copy.free
                                              : bed.status === 'RESERVED'
                                                ? copy.holdShort
                                                : copy.fixShort}
                                        </span>
                                      </div>
                                    </div>
                                    <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-60" />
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

    {/* Viewport-Pinned Thumb-Zone FAB above Mobile Bottom Navigation */}
    <div className="fixed right-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-30 flex flex-col items-end gap-2 md:hidden">
      {fabOpen && (
        <div className="flex flex-col items-end gap-2 rounded-2xl border border-slate-200 bg-white/95 p-2 shadow-2xl backdrop-blur-xl dark:border-white/15 dark:bg-[#0E1B24]/95">
          <button
            type="button"
            onClick={() => {
              setFabOpen(false);
              onOpenAddRoom(preferredFloorForAdd);
            }}
            className="flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white"
          >
            <BedDouble className="h-4 w-4" />
            <span>{copy.addRoom}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setFabOpen(false);
              onOpenAddFloor();
            }}
            className="flex min-h-[44px] w-full items-center gap-2 rounded-xl border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:border-white/10 dark:text-slate-200"
          >
            <Layers className="h-4 w-4" />
            <span>{copy.addFloor}</span>
          </button>
          {canManageHostel && (
            <button
              type="button"
              onClick={() => {
                setFabOpen(false);
                onOpenEditHostel();
              }}
              className="flex min-h-[44px] w-full items-center gap-2 rounded-xl border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:border-white/10 dark:text-slate-200"
            >
              <Pencil className="h-4 w-4" />
              <span>{copy.editHostel}</span>
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        aria-label={fabOpen ? 'Close quick add actions' : 'Add floor or room'}
        aria-expanded={fabOpen}
        onClick={() => setFabOpen((o) => !o)}
        className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-600 text-white shadow-lg shadow-emerald-950/35 transition-transform active:scale-95 dark:bg-emerald-500 dark:text-slate-950"
      >
        {fabOpen ? <X className="h-6 w-6" /> : <Plus className="h-6 w-6" />}
      </button>
    </div>
    </>
  );
}
