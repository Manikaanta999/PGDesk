import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, CheckCircle2, RotateCcw, User, Wrench, X } from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import { apiFetch } from '../../lib/api';
import { formatTitleCase } from '../../lib/format';
import { useToast } from '../../context/ToastContext';
import type { BedMapRoomItem } from './VisualBedMapSection';

export interface RearrangeRoomBedsModalProps {
  open: boolean;
  onClose: () => void;
  propertyId: number;
  room: BedMapRoomItem | null;
  onSaved: () => Promise<void> | void;
}

interface DraftBedSlot {
  bedId: number;
  bedLabel: string;
  originalStatus: 'VACANT' | 'OCCUPIED' | 'RESERVED' | 'MAINTENANCE';
  originalTenantId: number | null;
  tenantId: number | null;
  tenantName: string | null;
  tenantStatus: string | null;
}

function buildDraftSlots(targetRoom: BedMapRoomItem): DraftBedSlot[] {
  return targetRoom.beds.map((b) => ({
    bedId: b.id,
    bedLabel: b.bedLabel,
    originalStatus: b.status,
    originalTenantId: b.tenant?.id ?? null,
    tenantId: b.tenant?.id ?? null,
    tenantName: b.tenant?.name ?? null,
    tenantStatus: b.tenant?.status ?? null,
  }));
}

export function RearrangeRoomBedsModal({
  open,
  onClose,
  propertyId,
  room,
  onSaved,
}: RearrangeRoomBedsModalProps) {
  const { showToast } = useToast();
  const [slots, setSlots] = useState<DraftBedSlot[]>(() =>
    open && room ? buildDraftSlots(room) : []
  );
  const [selectedBedId, setSelectedBedId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const initSlots = (targetRoom: BedMapRoomItem) => {
    setSlots(buildDraftSlots(targetRoom));
    setSelectedBedId(null);
  };

  useEffect(() => {
    if (!open || !room) return;
    initSlots(room);
  }, [open, room]);

  const changedCount = useMemo(
    () => slots.filter((s) => s.tenantId !== s.originalTenantId).length,
    [slots]
  );

  const selectedSlot = useMemo(
    () => slots.find((s) => s.bedId === selectedBedId) ?? null,
    [slots, selectedBedId]
  );

  const handleTapBed = (targetBedId: number) => {
    const tapped = slots.find((s) => s.bedId === targetBedId);
    if (!tapped || tapped.originalStatus === 'MAINTENANCE') return;

    if (selectedBedId === null) {
      setSelectedBedId(targetBedId);
      return;
    }
    if (selectedBedId === targetBedId) {
      setSelectedBedId(null);
      return;
    }

    setSlots((prev) => {
      const first = prev.find((s) => s.bedId === selectedBedId);
      const second = prev.find((s) => s.bedId === targetBedId);
      if (!first || !second) return prev;
      return prev.map((s) => {
        if (s.bedId === first.bedId) {
          return {
            ...s,
            tenantId: second.tenantId,
            tenantName: second.tenantName,
            tenantStatus: second.tenantStatus,
          };
        }
        if (s.bedId === second.bedId) {
          return {
            ...s,
            tenantId: first.tenantId,
            tenantName: first.tenantName,
            tenantStatus: first.tenantStatus,
          };
        }
        return s;
      });
    });
    setSelectedBedId(null);
  };

  const handleSave = async () => {
    if (!room || saving || changedCount === 0) return;
    setSaving(true);
    try {
      await apiFetch(`/api/properties/${propertyId}/rooms/${room.id}/rearrange-beds`, {
        method: 'POST',
        body: JSON.stringify({
          assignments: slots.map((s) => ({ bedId: s.bedId, tenantId: s.tenantId })),
        }),
      });
      showToast(`Saved bed arrangement for Room ${room.roomNumber}.`);
      await onSaved();
      onClose();
    } catch (err: any) {
      showToast(err?.message || 'Could not save bed arrangement', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!open || !room) return null;

  return (
    <AccessibleModal
      open={open}
      busy={saving}
      onClose={onClose}
      ariaLabel={`Rearrange Beds in Room ${room.roomNumber}`}
      className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/65 p-0 backdrop-blur-md sm:items-center sm:p-4"
    >
      <div className="pg-modal-panel flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl dark:border-slate-800 dark:bg-[#0B1220]">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/10">
          <div>
            <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Rearrange Beds · Room {room.roomNumber}
            </h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Tap one bed, then tap another bed in this room to swap or move residents.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Close rearrange modal"
            className="flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {selectedSlot && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-900 dark:text-emerald-200">
              <span>
                Selected <strong>{selectedSlot.bedLabel}</strong> (
                {selectedSlot.tenantName ? formatTitleCase(selectedSlot.tenantName) : 'Empty'}) — tap another bed to swap
              </span>
              <button
                type="button"
                onClick={() => setSelectedBedId(null)}
                className="shrink-0 font-semibold underline"
              >
                Cancel
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {slots.map((slot) => {
              const isMaintenance = slot.originalStatus === 'MAINTENANCE';
              const isSelected = selectedBedId === slot.bedId;
              const hasChanged = slot.tenantId !== slot.originalTenantId;
              return (
                <button
                  key={slot.bedId}
                  type="button"
                  disabled={isMaintenance}
                  onClick={() => handleTapBed(slot.bedId)}
                  className={`flex min-h-[68px] flex-col justify-between rounded-xl border p-3 text-left transition-all ${
                    isMaintenance
                      ? 'cursor-not-allowed border-rose-300/60 bg-rose-50/50 opacity-65 dark:border-rose-900/50 dark:bg-rose-950/20'
                      : isSelected
                        ? 'border-emerald-600 bg-emerald-500/15 ring-2 ring-emerald-500/40 dark:border-emerald-400'
                        : hasChanged
                          ? 'border-sky-500/70 bg-sky-500/10 dark:border-sky-400/60'
                          : 'border-slate-200 bg-slate-50/70 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-950/60 dark:hover:bg-slate-900'
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                      {slot.bedLabel}
                    </span>
                    {isMaintenance ? (
                      <Wrench className="h-3.5 w-3.5 text-rose-500" aria-hidden="true" />
                    ) : hasChanged ? (
                      <span className="rounded-full bg-sky-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                        Moved
                      </span>
                    ) : slot.tenantId ? (
                      <User className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                    ) : (
                      <ArrowLeftRight className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    )}
                  </div>
                  <p className="mt-1.5 truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
                    {isMaintenance
                      ? 'Maintenance'
                      : slot.tenantName
                        ? formatTitleCase(slot.tenantName)
                        : slot.originalStatus === 'RESERVED'
                          ? 'Reserved (Empty)'
                          : 'Vacant (Empty)'}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-white/10">
          <button
            type="button"
            disabled={saving || changedCount === 0}
            onClick={() => room && initSlots(room)}
            className="inline-flex min-h-10 items-center gap-1 rounded-xl px-3 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset</span>
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || changedCount === 0}
              onClick={() => void handleSave()}
              className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{saving ? 'Saving...' : 'Save Arrangement'}</span>
            </button>
          </div>
        </div>
      </div>
    </AccessibleModal>
  );
}
