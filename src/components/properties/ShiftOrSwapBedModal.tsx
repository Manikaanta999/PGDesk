import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRightLeft, BedDouble, Check, Search, Sparkles, Users, X } from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import { Select } from '../ui/Select';
import { apiFetch } from '../../lib/api';
import { formatINR, formatTitleCase } from '../../lib/format';
import { formatShortOrdinalFloor } from '../../lib/bedMapCopy';
import { useToast } from '../../context/ToastContext';
import type { BedMapFloorItem } from './VisualBedMapSection';

export interface ShiftOrSwapBedModalProps {
  open: boolean;
  onClose: () => void;
  sourcePropertyId: number;
  allProperties: ReadonlyArray<{ id: number; name: string }>;
  currentRoom: { id: number; roomNumber: string; isAc: boolean; rentPerBed: number };
  currentBed: { id: number; bedLabel: string; effectiveRent: number };
  sourceTenant: { id: number; name: string; monthlyRent: number | null };
  initialMode?: 'shift' | 'swap';
  onCompleted: () => Promise<void> | void;
}

interface FlatBedCandidate {
  bedId: number;
  bedLabel: string;
  status: 'VACANT' | 'OCCUPIED' | 'RESERVED' | 'MAINTENANCE';
  effectiveRent: number;
  roomId: number;
  roomNumber: string;
  roomType: string;
  isAc: boolean;
  floorNumber: number;
  floorName: string;
  isSameRoom: boolean;
  tenant: {
    id: number;
    name: string;
    monthlyRent: number;
  } | null;
}

export function ShiftOrSwapBedModal({
  open,
  onClose,
  sourcePropertyId,
  allProperties,
  currentRoom,
  currentBed,
  sourceTenant,
  initialMode = 'shift',
  onCompleted,
}: ShiftOrSwapBedModalProps) {
  const { showToast } = useToast();
  const [mode, setMode] = useState<'shift' | 'swap'>(initialMode);
  const [targetPropertyId, setTargetPropertyId] = useState<number>(sourcePropertyId);
  const [floors, setFloors] = useState<BedMapFloorItem[]>([]);
  const [loadingBeds, setLoadingBeds] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedFloorNumber, setSelectedFloorNumber] = useState<number | 'ALL'>('ALL');
  const [selectedTargetBedId, setSelectedTargetBedId] = useState<number | null>(null);
  const [syncRent, setSyncRent] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setTargetPropertyId(sourcePropertyId);
    setSearch('');
    setSelectedFloorNumber('ALL');
    setSelectedTargetBedId(null);
    setSyncRent(false);
  }, [open, initialMode, sourcePropertyId, currentBed.id, sourceTenant.id]);

  const loadPropertyBeds = useCallback(
    async (propId: number) => {
      setLoadingBeds(true);
      try {
        const res = await apiFetch<{ floors: BedMapFloorItem[] }>(`/api/properties/${propId}/bed-map`);
        setFloors(res.floors ?? []);
      } catch (err: any) {
        showToast(err?.message || 'Could not load rooms & beds', 'error');
        setFloors([]);
      } finally {
        setLoadingBeds(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (!open || !targetPropertyId) return;
    void loadPropertyBeds(targetPropertyId);
  }, [open, targetPropertyId, loadPropertyBeds]);

  const candidates = useMemo<FlatBedCandidate[]>(() => {
    const out: FlatBedCandidate[] = [];
    for (const f of floors) {
      for (const r of f.rooms) {
        if (r.roomCategory === 'MANAGEMENT') continue;
        for (const b of r.beds) {
          if (b.id === currentBed.id) continue;
          out.push({
            bedId: b.id,
            bedLabel: b.bedLabel,
            status: b.status,
            effectiveRent: b.effectiveRent,
            roomId: r.id,
            roomNumber: r.roomNumber,
            roomType: r.roomType,
            isAc: r.isAc,
            floorNumber: f.floorNumber,
            floorName: f.name,
            isSameRoom: targetPropertyId === sourcePropertyId && r.id === currentRoom.id,
            tenant: b.tenant
              ? {
                  id: b.tenant.id,
                  name: b.tenant.name,
                  monthlyRent: b.tenant.monthlyRent,
                }
              : null,
          });
        }
      }
    }
    return out;
  }, [floors, currentBed.id, targetPropertyId, sourcePropertyId, currentRoom.id]);

  const query = search.trim().toLowerCase();

  const vacantCandidates = useMemo(() => {
    return candidates
      .filter((c) => c.status === 'VACANT' && c.tenant === null)
      .filter(
        (c) =>
          !query ||
          c.roomNumber.toLowerCase().includes(query) ||
          c.bedLabel.toLowerCase().includes(query) ||
          c.floorName.toLowerCase().includes(query)
      )
      .sort((a, b) => Number(b.isSameRoom) - Number(a.isSameRoom));
  }, [candidates, query]);

  const occupiedCandidates = useMemo(() => {
    return candidates
      .filter((c) => c.tenant !== null && c.tenant.id !== sourceTenant.id)
      .filter(
        (c) =>
          !query ||
          c.roomNumber.toLowerCase().includes(query) ||
          c.bedLabel.toLowerCase().includes(query) ||
          (c.tenant?.name || '').toLowerCase().includes(query)
      )
      .sort((a, b) => Number(b.isSameRoom) - Number(a.isSameRoom));
  }, [candidates, query, sourceTenant.id]);

  const activeModeCandidates = useMemo(
    () => (mode === 'shift' ? vacantCandidates : occupiedCandidates),
    [mode, vacantCandidates, occupiedCandidates]
  );

  const floorTabs = useMemo(() => {
    const byFloor = new Map<number, { floorNumber: number; floorName: string; count: number }>();
    for (const c of activeModeCandidates) {
      const existing = byFloor.get(c.floorNumber);
      if (existing) {
        existing.count += 1;
      } else {
        byFloor.set(c.floorNumber, {
          floorNumber: c.floorNumber,
          floorName: c.floorName,
          count: 1,
        });
      }
    }
    return Array.from(byFloor.values()).sort((a, b) => a.floorNumber - b.floorNumber);
  }, [activeModeCandidates]);

  const groupedRooms = useMemo(() => {
    const visible = activeModeCandidates.filter(
      (c) => query || selectedFloorNumber === 'ALL' || c.floorNumber === selectedFloorNumber
    );
    const byRoom = new Map<
      number,
      {
        roomId: number;
        roomNumber: string;
        roomType: string;
        isAc: boolean;
        floorNumber: number;
        floorName: string;
        isSameRoom: boolean;
        beds: FlatBedCandidate[];
      }
    >();
    for (const c of visible) {
      const group = byRoom.get(c.roomId) ?? {
        roomId: c.roomId,
        roomNumber: c.roomNumber,
        roomType: c.roomType,
        isAc: c.isAc,
        floorNumber: c.floorNumber,
        floorName: c.floorName,
        isSameRoom: c.isSameRoom,
        beds: [],
      };
      group.beds.push(c);
      byRoom.set(c.roomId, group);
    }
    return Array.from(byRoom.values()).sort((a, b) => {
      if (a.isSameRoom !== b.isSameRoom) return a.isSameRoom ? -1 : 1;
      if (a.floorNumber !== b.floorNumber) return a.floorNumber - b.floorNumber;
      return a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true });
    });
  }, [activeModeCandidates, query, selectedFloorNumber]);

  const selectedCandidate = useMemo(
    () => activeModeCandidates.find((c) => c.bedId === selectedTargetBedId) ?? null,
    [activeModeCandidates, selectedTargetBedId]
  );

  const sourceCurrentRent = sourceTenant.monthlyRent ?? currentBed.effectiveRent;
  const shiftRentDiffers = Boolean(
    mode === 'shift' && selectedCandidate && selectedCandidate.effectiveRent !== sourceCurrentRent
  );
  const swapRentDiffers = Boolean(
    mode === 'swap' &&
      selectedCandidate?.tenant &&
      (selectedCandidate.effectiveRent !== sourceCurrentRent ||
        currentBed.effectiveRent !== selectedCandidate.tenant.monthlyRent)
  );

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCandidate || saving) return;

    setSaving(true);
    try {
      if (mode === 'shift') {
        await apiFetch(`/api/tenants/${sourceTenant.id}/transfer`, {
          method: 'POST',
          body: JSON.stringify({
            targetBedId: selectedCandidate.bedId,
            ...(syncRent ? { monthlyRent: selectedCandidate.effectiveRent } : {}),
          }),
        });
        showToast(
          `${formatTitleCase(sourceTenant.name)} shifted to Room ${selectedCandidate.roomNumber} · ${selectedCandidate.bedLabel}.`
        );
      } else {
        if (!selectedCandidate.tenant) return;
        await apiFetch('/api/tenants/swap-beds', {
          method: 'POST',
          body: JSON.stringify({
            tenantAId: sourceTenant.id,
            tenantBId: selectedCandidate.tenant.id,
            updateRentToTargetRoom: syncRent,
          }),
        });
        showToast(
          `Swapped beds: ${formatTitleCase(sourceTenant.name)} ↔ ${formatTitleCase(selectedCandidate.tenant.name)}.`
        );
      }
      await onCompleted();
      onClose();
    } catch (err: any) {
      showToast(err?.message || 'Could not update bed assignment', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <AccessibleModal
      open={open}
      busy={saving}
      onClose={onClose}
      ariaLabel={`Shift or Swap Bed for ${sourceTenant.name}`}
      className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/65 p-0 backdrop-blur-md sm:items-center sm:p-4"
    >
      <form
        onSubmit={handleConfirm}
        className="pg-modal-panel flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl dark:border-slate-800 dark:bg-[#0B1220]"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/10">
          <div className="min-w-0">
            <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Shift / Swap Bed
            </h3>
            <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
              {formatTitleCase(sourceTenant.name)} · Room {currentRoom.roomNumber} ({currentBed.bedLabel}) ·{' '}
              {formatINR(sourceCurrentRent)}/mo
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Close shift or swap modal"
            className="flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="grid grid-cols-2 gap-2 border-b border-slate-200 bg-slate-50/70 px-5 py-3 dark:border-white/10 dark:bg-slate-950/40">
          <button
            type="button"
            onClick={() => {
              setMode('shift');
              setSelectedFloorNumber('ALL');
              setSelectedTargetBedId(null);
              setSyncRent(false);
            }}
            className={`inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition-colors ${
              mode === 'shift'
                ? 'bg-[#065F46] text-white shadow-sm'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
            }`}
          >
            <BedDouble className="h-3.5 w-3.5 shrink-0" />
            <span>Move to Empty Bed</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('swap');
              setSelectedFloorNumber('ALL');
              setSelectedTargetBedId(null);
              setSyncRent(false);
            }}
            className={`inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition-colors ${
              mode === 'swap'
                ? 'bg-[#065F46] text-white shadow-sm'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
            }`}
          >
            <ArrowRightLeft className="h-3.5 w-3.5 shrink-0" />
            <span>Swap with Resident</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-3 overflow-y-auto overscroll-contain px-5 py-4">
          <div className="grid gap-2.5 sm:grid-cols-2">
            {allProperties.length > 1 && (
              <div>
                <label htmlFor="shift-swap-hostel" className="block text-[11px] font-medium text-slate-500">
                  Hostel
                </label>
                <Select
                  id="shift-swap-hostel"
                  value={String(targetPropertyId)}
                  onChange={(e) => {
                    setTargetPropertyId(Number(e.target.value));
                    setSelectedFloorNumber('ALL');
                    setSelectedTargetBedId(null);
                  }}
                  className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  {allProperties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </div>
            )}
            <div className={allProperties.length > 1 ? '' : 'sm:col-span-2'}>
              <label htmlFor="shift-swap-search" className="block text-[11px] font-medium text-slate-500">
                Search Room or Student
              </label>
              <div className="relative mt-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  id="shift-swap-search"
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={mode === 'shift' ? 'Search room # (e.g. 102)...' : 'Search room # or resident name...'}
                  className="h-10 w-full rounded-xl border border-slate-200 bg-white pl-8 pr-8 text-base md:text-xs dark:border-slate-700 dark:bg-slate-950"
                />
                {search && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Floor Tabs (hidden when search filters across all floors) */}
          {!loadingBeds && !query && floorTabs.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
              <button
                type="button"
                aria-pressed={selectedFloorNumber === 'ALL'}
                onClick={() => setSelectedFloorNumber('ALL')}
                className={`inline-flex min-h-[38px] shrink-0 items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                  selectedFloorNumber === 'ALL'
                    ? 'border-[#065F46] bg-[#065F46] text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200'
                }`}
              >
                All Floors ({activeModeCandidates.length})
              </button>
              {floorTabs.map((ft) => {
                const active = selectedFloorNumber === ft.floorNumber;
                return (
                  <button
                    key={ft.floorNumber}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedFloorNumber(ft.floorNumber)}
                    className={`inline-flex min-h-[38px] shrink-0 items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                      active
                        ? 'border-[#065F46] bg-[#065F46] text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200'
                    }`}
                  >
                    {formatShortOrdinalFloor(ft.floorNumber, ft.floorName)} ({ft.count})
                  </button>
                );
              })}
            </div>
          )}

          {loadingBeds ? (
            <p className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">Loading rooms and beds...</p>
          ) : groupedRooms.length === 0 ? (
            mode === 'shift' ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-center text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
                No vacant beds available{search ? ' matching your search' : ''}. Switch to{' '}
                <button
                  type="button"
                  onClick={() => setMode('swap')}
                  className="font-semibold text-[#065F46] underline dark:text-emerald-400"
                >
                  Swap with Resident
                </button>{' '}
                if the target room is full.
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-center text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
                No other occupied beds found to swap with.
              </div>
            )
          ) : (
            <div className="space-y-3">
              {groupedRooms.map((roomGroup) => (
                <section
                  key={roomGroup.roomId}
                  aria-label={`Room ${roomGroup.roomNumber}`}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="font-mono font-bold text-slate-900 dark:text-white">
                        Room {roomGroup.roomNumber}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">
                        · {formatShortOrdinalFloor(roomGroup.floorNumber, roomGroup.floorName)} ·{' '}
                        {roomGroup.roomType} · {roomGroup.isAc ? 'AC' : 'Non-AC'}
                      </span>
                      {roomGroup.isSameRoom && (
                        <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-800 dark:text-sky-300">
                          Same Room
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                      {roomGroup.beds.length} {mode === 'shift' ? 'free' : 'occupied'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {roomGroup.beds.map((c) => {
                      const selected = selectedTargetBedId === c.bedId;
                      return (
                        <button
                          key={c.bedId}
                          type="button"
                          onClick={() => setSelectedTargetBedId(c.bedId)}
                          className={`flex min-h-[56px] flex-col justify-between rounded-xl border p-2.5 text-left text-xs transition-colors ${
                            selected
                              ? 'border-emerald-600 bg-emerald-500/15 text-slate-950 ring-2 ring-emerald-500/40 dark:border-emerald-400 dark:bg-emerald-500/20 dark:text-white'
                              : 'border-slate-200 bg-white hover:border-emerald-500/50 hover:bg-emerald-50/40 dark:border-slate-800 dark:bg-[#0B1220] dark:hover:border-emerald-500/50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-mono font-bold text-slate-900 dark:text-white">
                              {c.bedLabel}
                            </span>
                            {selected && <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />}
                          </div>
                          <p className="mt-1 truncate text-[11px] text-slate-600 dark:text-slate-300">
                            {mode === 'swap'
                              ? formatTitleCase(c.tenant?.name || 'Resident')
                              : `${formatINR(c.effectiveRent)}/mo`}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}

          {selectedCandidate && (
            <div className="space-y-2 rounded-xl border border-emerald-500/35 bg-emerald-500/5 p-3 text-xs dark:border-emerald-400/30">
              {mode === 'shift' ? (
                <p className="font-medium text-slate-900 dark:text-white">
                  <Sparkles className="mr-1.5 inline h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  Move <strong>{formatTitleCase(sourceTenant.name)}</strong>: Room {currentRoom.roomNumber} (
                  {currentBed.bedLabel}) → Room {selectedCandidate.roomNumber} ({selectedCandidate.bedLabel})
                </p>
              ) : (
                <p className="font-medium text-slate-900 dark:text-white">
                  <Users className="mr-1.5 inline h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <strong>{formatTitleCase(sourceTenant.name)}</strong> (Room {currentRoom.roomNumber} ·{' '}
                  {currentBed.bedLabel}) ↔{' '}
                  <strong>{formatTitleCase(selectedCandidate.tenant?.name || 'Resident')}</strong> (Room{' '}
                  {selectedCandidate.roomNumber} · {selectedCandidate.bedLabel})
                </p>
              )}

              {(shiftRentDiffers || swapRentDiffers) && (
                <label className="flex items-start gap-2 pt-1 text-[11px] text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={syncRent}
                    onChange={(e) => setSyncRent(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    {mode === 'shift'
                      ? `Update monthly rent from ${formatINR(sourceCurrentRent)} to ${formatINR(selectedCandidate.effectiveRent)} for future bills`
                      : `Update both residents' monthly rent to match their new room rates`}
                  </span>
                </label>
              )}
            </div>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="pg-btn-secondary min-h-11 px-4 py-2 text-xs"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!selectedCandidate || saving}
            className="pg-btn-primary min-h-11 px-4 py-2 text-xs disabled:opacity-50"
          >
            {saving
              ? 'Updating...'
              : mode === 'shift'
                ? 'Confirm Shift'
                : 'Confirm Swap'}
          </button>
        </div>
      </form>
    </AccessibleModal>
  );
}
