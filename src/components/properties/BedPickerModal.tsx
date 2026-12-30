import { useEffect, useMemo, useState } from 'react';
import { Check, Clock, Lock, Search, Sparkles, User, Wrench, X } from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import {
  formatCompactBedCode,
  formatCompactRupee,
  formatShortOrdinalFloor,
} from '../../lib/bedMapCopy';
import { formatINR } from '../../lib/format';
import {
  findNextFreeBed,
  groupBedsForPicker,
  isSetupBedAvailable,
  resolveSetupBedRent,
  type LogbookCopy,
  type SetupBedInfo,
} from '../../lib/logbookCopy';

interface BedPickerModalProps {
  open: boolean;
  beds: readonly SetupBedInfo[];
  selectedBedId?: number;
  takenBedToStudentLabel: ReadonlyMap<number, string>;
  copy: LogbookCopy;
  onSelectBed: (bed: SetupBedInfo) => void;
  onClose: () => void;
}

export function BedPickerModal({
  open,
  beds,
  selectedBedId,
  takenBedToStudentLabel,
  copy,
  onSelectBed,
  onClose,
}: BedPickerModalProps) {
  const takenBedIds = useMemo(
    () => new Set<number>(takenBedToStudentLabel.keys()),
    [takenBedToStudentLabel]
  );

  const groupedFloors = useMemo(
    () => groupBedsForPicker(beds, takenBedIds),
    [beds, takenBedIds]
  );

  const [search, setSearch] = useState('');
  const [selectedFloorNumber, setSelectedFloorNumber] = useState<number>(
    () => groupedFloors[0]?.floorNumber ?? 1
  );
  const [selectedRoomNumber, setSelectedRoomNumber] = useState<string>('');

  // Initialize floor & room focus cleanly every time picker opens
  useEffect(() => {
    if (!open) return;
    setSearch('');
    const current = selectedBedId ? beds.find((b) => b.id === selectedBedId) : undefined;
    if (current) {
      setSelectedFloorNumber(current.floorNumber);
      setSelectedRoomNumber(current.roomNumber);
      return;
    }
    const firstFloorWithFree =
      groupedFloors.find((f) => f.freeCount > 0) ?? groupedFloors[0];
    if (firstFloorWithFree) {
      setSelectedFloorNumber(firstFloorWithFree.floorNumber);
      const firstRoomWithFree =
        firstFloorWithFree.rooms.find((r) => r.freeCount > 0) ?? firstFloorWithFree.rooms[0];
      setSelectedRoomNumber(firstRoomWithFree?.roomNumber ?? '');
    }
  }, [open, selectedBedId, beds, groupedFloors]);

  const query = search.trim().toLowerCase();

  const matchingRoomsAcrossFloors = useMemo(() => {
    if (!query) return null;
    const matches: Array<{
      floorNumber: number;
      floorName: string;
      room: (typeof groupedFloors)[number]['rooms'][number];
    }> = [];
    for (const f of groupedFloors) {
      for (const r of f.rooms) {
        if (
          r.roomNumber.toLowerCase().includes(query) ||
          `room ${r.roomNumber}`.toLowerCase().includes(query)
        ) {
          matches.push({ floorNumber: f.floorNumber, floorName: f.floorName, room: r });
        }
      }
    }
    return matches;
  }, [groupedFloors, query]);

  const activeFloor = useMemo(
    () =>
      groupedFloors.find((f) => f.floorNumber === selectedFloorNumber) ?? groupedFloors[0],
    [groupedFloors, selectedFloorNumber]
  );

  const displayedRooms = useMemo(() => {
    if (matchingRoomsAcrossFloors) {
      return matchingRoomsAcrossFloors.map((m) => ({
        ...m.room,
        floorLabel: formatShortOrdinalFloor(m.floorNumber, m.floorName),
      }));
    }
    return (activeFloor?.rooms ?? []).map((r) => ({
      ...r,
      floorLabel: undefined as string | undefined,
    }));
  }, [matchingRoomsAcrossFloors, activeFloor]);

  const activeRoom = useMemo(() => {
    const exact = displayedRooms.find((r) => r.roomNumber === selectedRoomNumber);
    return exact ?? displayedRooms.find((r) => r.freeCount > 0) ?? displayedRooms[0];
  }, [displayedRooms, selectedRoomNumber]);

  const nextFree = useMemo(
    () => findNextFreeBed(beds, takenBedIds),
    [beds, takenBedIds]
  );

  if (!open) return null;

  return (
    <AccessibleModal
      open
      onClose={onClose}
      ariaLabel={copy.bedPickerTitle}
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
    >
      <div className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border-t border-slate-200 bg-white pb-[max(1rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:border sm:pb-4 dark:border-white/15 dark:bg-[#0D1821]">
        {/* Drag pill on mobile */}
        <div className="flex shrink-0 justify-center pt-2.5 sm:hidden">
          <span className="h-1 w-10 rounded-full bg-slate-300 dark:bg-white/20" aria-hidden="true" />
        </div>

        {/* Sticky Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-white/10">
          <h3 className="font-display text-base font-bold text-slate-950 dark:text-white">
            {copy.bedPickerTitle}
          </h3>
          <div className="flex items-center gap-1.5">
            {nextFree && (
              <button
                type="button"
                onClick={() => {
                  onSelectBed(nextFree);
                  onClose();
                }}
                className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-emerald-500/40 bg-emerald-500/12 px-2.5 py-1 text-xs font-semibold text-[#065F46] hover:bg-emerald-500/20 dark:text-emerald-300"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{copy.nextFreeBed}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={copy.bedPickerCloseAria}
              className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-white/15 dark:text-slate-300 dark:hover:bg-white/10"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="space-y-3.5 overflow-y-auto px-4 pt-3.5 pb-2">
          {/* Room # Search */}
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-3 h-4 w-4 text-slate-500 dark:text-slate-400"
              aria-hidden="true"
            />
            <input
              type="text"
              inputMode="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={copy.bedPickerSearch}
              aria-label={copy.bedPickerSearch}
              className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-slate-50 py-2 pr-10 pl-9 text-sm text-slate-950 placeholder:text-slate-500 focus-visible:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-white/20 dark:bg-slate-950/70 dark:text-white"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch('')}
                className="absolute right-1 inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-300"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>

          {/* Row 1: Floor Pills (hidden when global room search is active) */}
          {!query && groupedFloors.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
              {groupedFloors.map((floor) => {
                const active = activeFloor?.floorNumber === floor.floorNumber;
                return (
                  <button
                    key={floor.floorNumber}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setSelectedFloorNumber(floor.floorNumber);
                      const firstFree = floor.rooms.find((r) => r.freeCount > 0) ?? floor.rooms[0];
                      setSelectedRoomNumber(firstFree?.roomNumber ?? '');
                    }}
                    className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                      active
                        ? 'border-[#065F46] bg-[#065F46] text-white dark:border-emerald-400 dark:bg-emerald-500 dark:text-slate-950'
                        : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-white/20 dark:bg-[#10202C] dark:text-slate-100 dark:hover:bg-[#162C3C]'
                    }`}
                  >
                    <span>{formatShortOrdinalFloor(floor.floorNumber, floor.floorName)}</span>
                    <span className="font-mono text-[11px] opacity-85">
                      ({copy.bedPickerFreeCount(floor.freeCount)})
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Row 2: Room Pills */}
          {displayedRooms.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 p-4 text-center text-xs text-slate-600 dark:border-white/15 dark:text-slate-300">
              {copy.bedPickerNoMatch}
            </p>
          ) : (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
              {displayedRooms.map((room) => {
                const isRoomSelected = activeRoom?.roomNumber === room.roomNumber;
                return (
                  <button
                    key={`${room.floorLabel ?? ''}-${room.roomNumber}`}
                    type="button"
                    aria-pressed={isRoomSelected}
                    onClick={() => setSelectedRoomNumber(room.roomNumber)}
                    className={`inline-flex min-h-[44px] shrink-0 flex-col items-start justify-center rounded-xl border px-3 py-1.5 text-left transition-colors ${
                      isRoomSelected
                        ? 'border-emerald-500 bg-emerald-500/15 text-emerald-950 dark:border-emerald-400 dark:bg-emerald-500/20 dark:text-emerald-100'
                        : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-white/15 dark:bg-[#10202C] dark:text-slate-100 dark:hover:bg-[#162C3C]'
                    }`}
                  >
                    <span className="font-mono text-xs font-bold whitespace-nowrap">
                      {room.floorLabel ? `${room.floorLabel} · ` : ''}Room {room.roomNumber}
                    </span>
                    <span
                      className={`text-[10px] font-semibold ${
                        room.freeCount > 0
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {copy.bedPickerFreeCount(room.freeCount)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Row 3: Selected Room Context + Bed Tiles */}
          {activeRoom && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-3 dark:border-white/10 dark:bg-slate-950/60">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs">
                  <span className="font-mono font-bold text-slate-950 dark:text-white">
                    Room {activeRoom.roomNumber}
                  </span>
                  <span className="ml-1.5 font-medium text-slate-600 dark:text-slate-300">
                    {[
                      activeRoom.roomType,
                      activeRoom.isAc !== undefined ? (activeRoom.isAc ? 'AC' : 'Non-AC') : undefined,
                      activeRoom.rentPerBed ? `${formatCompactRupee(activeRoom.rentPerBed)}/mo` : undefined,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                  {copy.bedPickerFreeCount(activeRoom.freeCount)}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {activeRoom.beds.map((bed, idx) => {
                  const isCurrentSelection = bed.id === selectedBedId;
                  const takenByLabel = takenBedToStudentLabel.get(bed.id);
                  const available = isSetupBedAvailable(bed, isCurrentSelection ? undefined : takenBedIds);
                  const bedRent = resolveSetupBedRent(bed);
                  const shortCode = formatCompactBedCode(bed.bedLabel, idx);

                  return (
                    <button
                      key={bed.id}
                      type="button"
                      disabled={!available && !isCurrentSelection}
                      onClick={() => {
                        onSelectBed(bed);
                        onClose();
                      }}
                      className={`flex min-h-[70px] flex-col justify-between rounded-xl border p-2.5 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                        isCurrentSelection
                          ? 'border-emerald-500 bg-emerald-500/20 text-emerald-950 ring-2 ring-emerald-500/60 dark:border-emerald-400 dark:text-white'
                          : available
                            ? 'border-emerald-400/80 bg-white text-slate-900 hover:border-emerald-600 hover:bg-emerald-50/70 dark:border-emerald-500/40 dark:bg-[#0E1B24] dark:text-emerald-50 dark:hover:border-emerald-400 dark:hover:bg-[#132531]'
                            : 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400 opacity-60 dark:border-white/10 dark:bg-slate-900/60 dark:text-slate-500'
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-1">
                        <span className="font-mono text-xs font-bold">{shortCode}</span>
                        {isCurrentSelection ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-300" aria-hidden="true" />
                        ) : bed.status === 'OCCUPIED' ? (
                          <User className="h-3 w-3" aria-hidden="true" />
                        ) : bed.status === 'MAINTENANCE' ? (
                          <Wrench className="h-3 w-3" aria-hidden="true" />
                        ) : takenByLabel ? (
                          <Lock className="h-3 w-3 text-amber-500" aria-hidden="true" />
                        ) : bed.status === 'RESERVED' ? (
                          <Clock className="h-3 w-3 text-amber-500" aria-hidden="true" />
                        ) : (
                          <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-[11px] font-semibold">
                          {isCurrentSelection
                            ? 'Selected'
                            : takenByLabel
                              ? takenByLabel
                              : bed.status === 'OCCUPIED'
                                ? copy.bedOccupied
                                : bed.status === 'MAINTENANCE'
                                  ? copy.bedFix
                                  : copy.bedFree}
                        </p>
                        {bedRent && (available || isCurrentSelection) && (
                          <p className="font-mono text-[10px] opacity-80">{formatINR(bedRent)}</p>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </AccessibleModal>
  );
}
