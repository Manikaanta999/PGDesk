import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BedDouble,
  Building2,
  Check,
  Eraser,
  Layers,
  Lock,
  Shield,
  SlidersHorizontal,
  Snowflake,
  Sparkles,
  X,
} from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import { apiFetch } from '../../lib/api';
import {
  applyBrushToCell,
  formatFloorDisplayName,
  formatManagementPurposeLabel,
  generateInitialWizardGrid,
  MANAGEMENT_PURPOSES,
  paintColumnCells,
  paintFloorCells,
  summarizeWizardGrid,
  type GroundFloorFormat,
  type ManagementPurpose,
  type RoomNumberingStyle,
  type WizardBrush,
  type WizardRoomCell,
} from '../../lib/bulkRoomWizard';
import { useToast } from '../../context/ToastContext';

export interface BulkCreateRoomsResult {
  createdFloorsCount: number;
  createdRoomsCount: number;
  createdBedsCount: number;
  managementRoomsCount: number;
  skippedRoomNumbers: string[];
}

interface BulkRoomSetupModalProps {
  open: boolean;
  propertyId: number;
  propertyName: string;
  existingRoomNumbers: string[];
  onClose: () => void;
  onCreated: (result: BulkCreateRoomsResult) => Promise<void> | void;
}

const DEFAULT_RENT_BY_SHARING: Record<number, number> = {
  1: 11000,
  2: 8500,
  3: 7000,
  4: 6000,
  5: 5500,
  6: 5000,
};

const SHARING_TIERS = [1, 2, 3, 4, 5, 6] as const;

export function BulkRoomSetupModal({
  open,
  propertyId,
  propertyName,
  existingRoomNumbers,
  onClose,
  onCreated,
}: BulkRoomSetupModalProps) {
  const { showToast } = useToast();

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [startFloor, setStartFloor] = useState<number>(1);
  const [endFloor, setEndFloor] = useState<number>(5);
  const [startRoomNum, setStartRoomNum] = useState<number>(1);
  const [endRoomNum, setEndRoomNum] = useState<number>(13);
  const [style, setStyle] = useState<RoomNumberingStyle>('STANDARD');
  const [groundFormat, setGroundFormat] = useState<GroundFloorFormat>('G_PREFIX');
  const [prefix, setPrefix] = useState<string>('');
  const [defaultSharing, setDefaultSharing] = useState<number>(4);
  const [defaultAc, setDefaultAc] = useState<boolean>(false);
  const [defaultAttachedBath, setDefaultAttachedBath] = useState<boolean>(true);
  const [rentBySharing, setRentBySharing] = useState<Record<number, number>>(
    DEFAULT_RENT_BY_SHARING
  );

  const [gridCells, setGridCells] = useState<WizardRoomCell[]>([]);
  const [activeBrush, setActiveBrush] = useState<WizardBrush | { kind: 'INSPECT' }>({
    kind: 'SHARING',
    sharing: 5,
  });
  const [inspectedCellKey, setInspectedCellKey] = useState<string | null>(null);
  const [mgmtPurpose, setMgmtPurpose] = useState<ManagementPurpose>('OWNER_STAY');
  const [mgmtNote, setMgmtNote] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);

  const existingSet = useMemo(
    () => new Set((existingRoomNumbers ?? []).map((n) => String(n).trim().toLowerCase())),
    [existingRoomNumbers]
  );

  const rangeValid =
    startFloor >= 0 &&
    endFloor >= startFloor &&
    endFloor <= 50 &&
    startRoomNum >= 1 &&
    endRoomNum >= startRoomNum &&
    endRoomNum <= 50;

  const estimatedTotal = rangeValid
    ? (endFloor - startFloor + 1) * (endRoomNum - startRoomNum + 1)
    : 0;
  const exceedsMaxRooms = estimatedTotal > 500;

  const generateAndGoToStep2 = () => {
    if (!rangeValid || exceedsMaxRooms) return;
    const generated = generateInitialWizardGrid({
      startFloor,
      endFloor,
      startRoomNum,
      endRoomNum,
      style,
      groundFormat,
      prefix,
      defaultSharing,
      rentBySharing,
      existingRoomNumbers: existingSet,
    }).map((cell) => ({
      ...cell,
      isAc: defaultAc,
      attachedBath: defaultAttachedBath,
    }));
    setGridCells(generated);
    setInspectedCellKey(null);
    setStep(2);
  };

  const summary = useMemo(() => summarizeWizardGrid(gridCells), [gridCells]);

  const floorNumbersInGrid = useMemo(() => {
    const seen = new Set<number>();
    const out: number[] = [];
    for (const c of gridCells) {
      if (!seen.has(c.floorNumber)) {
        seen.add(c.floorNumber);
        out.push(c.floorNumber);
      }
    }
    return out.sort((a, b) => a - b);
  }, [gridCells]);

  const slotHeaders = useMemo(() => {
    const seen = new Map<number, string>();
    for (const c of gridCells) {
      if (!seen.has(c.slotIndex)) {
        seen.set(c.slotIndex, c.slotLabel);
      }
    }
    return Array.from(seen.entries())
      .sort(([a], [b]) => a - b)
      .map(([slotIndex, slotLabel]) => ({ slotIndex, slotLabel }));
  }, [gridCells]);

  const effectiveBrush: WizardBrush | null =
    activeBrush.kind === 'INSPECT'
      ? null
      : activeBrush.kind === 'MANAGEMENT'
        ? { kind: 'MANAGEMENT', purpose: mgmtPurpose, note: mgmtNote }
        : activeBrush;

  const inspectedCell = useMemo(
    () =>
      inspectedCellKey
        ? gridCells.find((c) => c.key === inspectedCellKey && !c.existsInDb) ?? null
        : null,
    [gridCells, inspectedCellKey]
  );

  const handleCellClick = (key: string) => {
    if (activeBrush.kind === 'INSPECT' || !effectiveBrush) {
      setInspectedCellKey((prev) => (prev === key ? null : key));
      return;
    }
    setGridCells((prev) =>
      prev.map((c) =>
        c.key === key
          ? applyBrushToCell(c, effectiveBrush, rentBySharing, { toggleRemove: true })
          : c
      )
    );
  };

  const handleColumnClick = (slotIndex: number) => {
    if (!effectiveBrush) return;
    setGridCells((prev) => paintColumnCells(prev, slotIndex, effectiveBrush, rentBySharing));
  };

  const handleFloorClick = (floorNumber: number) => {
    if (!effectiveBrush) return;
    setGridCells((prev) => paintFloorCells(prev, floorNumber, effectiveBrush, rentBySharing));
  };

  const updateSingleCell = (key: string, updater: (cell: WizardRoomCell) => WizardRoomCell) => {
    setGridCells((prev) =>
      prev.map((c) => (c.key === key && !c.existsInDb ? updater(c) : c))
    );
  };

  const handleResetAndClose = () => {
    if (submitting) return;
    setStep(1);
    onClose();
  };

  const handleSubmitBulkCreate = async () => {
    if (submitting || summary.activeNewRoomsCount === 0) return;
    setSubmitting(true);
    try {
      const payloadRooms = gridCells
        .filter((c) => !c.existsInDb && !c.removed)
        .map((c) => ({
          floorNumber: c.floorNumber,
          floorLabel: c.floorLabel,
          roomNumber: c.roomNumber,
          roomCategory: c.roomCategory,
          managementPurpose: c.roomCategory === 'MANAGEMENT' ? c.managementPurpose : undefined,
          managementNote:
            c.roomCategory === 'MANAGEMENT' && c.managementNote.trim()
              ? c.managementNote.trim()
              : undefined,
          sharingCapacity: c.roomCategory === 'MANAGEMENT' ? 0 : c.sharingCapacity,
          defaultMonthlyRent: c.roomCategory === 'MANAGEMENT' ? 0 : c.defaultMonthlyRent,
          isAc: c.isAc,
          attachedBath: c.attachedBath,
        }));

      const res = await apiFetch<BulkCreateRoomsResult>(
        `/api/properties/${propertyId}/rooms/bulk`,
        {
          method: 'POST',
          body: JSON.stringify({
            rooms: payloadRooms,
            skipExisting: true,
          }),
        }
      );

      showToast(
        `Created ${res.createdRoomsCount} rooms (${res.createdBedsCount} beds${
          res.managementRoomsCount > 0 ? `, ${res.managementRoomsCount} management` : ''
        })!`,
        'success'
      );
      await onCreated(res);
      setStep(1);
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create rooms in bulk', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const previewFirstRoom = rangeValid
    ? generateInitialWizardGrid({
        startFloor,
        endFloor: startFloor,
        startRoomNum,
        endRoomNum: startRoomNum,
        style,
        groundFormat,
        prefix,
        defaultSharing,
        rentBySharing,
        existingRoomNumbers: new Set(),
      })[0]?.roomNumber ?? '101'
    : '101';

  const previewLastRoom = rangeValid
    ? generateInitialWizardGrid({
        startFloor,
        endFloor,
        startRoomNum,
        endRoomNum,
        style,
        groundFormat,
        prefix,
        defaultSharing,
        rentBySharing,
        existingRoomNumbers: new Set(),
      }).slice(-1)[0]?.roomNumber ?? '513'
    : '513';

  return (
    <AccessibleModal
      open={open}
      busy={submitting}
      onClose={handleResetAndClose}
      ariaLabelledBy="bulk-room-wizard-title"
      className="fixed inset-0 z-[75] flex items-end justify-center bg-slate-950/70 p-0 backdrop-blur-sm focus:outline-none sm:items-center sm:p-4"
    >
      <div className="flex h-[100dvh] w-full max-w-4xl flex-col overflow-hidden bg-white shadow-2xl sm:h-auto sm:max-h-[90dvh] sm:rounded-2xl sm:border sm:border-slate-200 dark:bg-slate-950 dark:sm:border-slate-800">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-4 py-3.5 sm:px-6 dark:border-slate-800">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                <Layers className="h-4 w-4" aria-hidden="true" />
              </span>
              <h2
                id="bulk-room-wizard-title"
                className="truncate text-base font-bold text-slate-900 sm:text-lg dark:text-white"
              >
                Bulk Floor &amp; Room Setup
              </h2>
            </div>
            <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
              {propertyName || 'Hostel'} · Step {step} of 3:{' '}
              {step === 1
                ? 'Floors, Range & Defaults'
                : step === 2
                  ? 'Paint Exceptions & Management Rooms'
                  : 'Review & Create'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleResetAndClose}
            disabled={submitting}
            aria-label="Close bulk room setup"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Progress Strip */}
        <div className="grid shrink-0 grid-cols-3 gap-1 border-b border-slate-100 bg-slate-50/70 px-4 py-2 sm:px-6 dark:border-slate-800/80 dark:bg-slate-900/50">
          {[
            { num: 1, label: '1. Defaults' },
            { num: 2, label: '2. Paint Grid' },
            { num: 3, label: '3. Confirm' },
          ].map((item) => (
            <div
              key={item.num}
              className={`rounded-lg px-2 py-1 text-center text-xs font-semibold transition-colors ${
                step === item.num
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : step > item.num
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {item.label}
            </div>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
          {step === 1 && (
            <div className="space-y-5">
              {/* Floors & Rooms per floor */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Starting Floor (0 = Ground)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={50}
                    value={startFloor}
                    onChange={(e) => setStartFloor(Math.max(0, Math.min(50, Number(e.target.value) || 0)))}
                    className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-emerald-500 focus:outline-none sm:text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Ending Floor
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={50}
                    value={endFloor}
                    onChange={(e) => setEndFloor(Math.max(0, Math.min(50, Number(e.target.value) || 0)))}
                    className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-emerald-500 focus:outline-none sm:text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Room # From
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={startRoomNum}
                    onChange={(e) => setStartRoomNum(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
                    className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-emerald-500 focus:outline-none sm:text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Room # To
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={endRoomNum}
                    onChange={(e) => setEndRoomNum(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
                    className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-emerald-500 focus:outline-none sm:text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {/* Numbering Style + Prefix */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Room Numbering Format
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setStyle('STANDARD')}
                      className={`min-h-[44px] rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors ${
                        style === 'STANDARD'
                          ? 'border-emerald-500 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-900'
                      }`}
                    >
                      <div>Floor + 2 digits</div>
                      <div className="text-[11px] font-normal opacity-80">101–113, 201–213</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setStyle('CONTINUOUS')}
                      className={`min-h-[44px] rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors ${
                        style === 'CONTINUOUS'
                          ? 'border-emerald-500 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-900'
                      }`}
                    >
                      <div>Continuous</div>
                      <div className="text-[11px] font-normal opacity-80">1, 2, 3 … 65</div>
                    </button>
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Block Prefix (Optional)
                  </label>
                  <input
                    type="text"
                    maxLength={6}
                    placeholder="e.g. A-"
                    value={prefix}
                    onChange={(e) => setPrefix(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-emerald-500 focus:outline-none sm:text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {startFloor === 0 && style === 'STANDARD' && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900/60">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Ground floor numbering:
                  </span>
                  {(['G_PREFIX', 'ZERO_PREFIX'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => setGroundFormat(fmt)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                        groundFormat === fmt
                          ? 'bg-emerald-600 text-white'
                          : 'border border-slate-300 text-slate-700 dark:border-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {fmt === 'G_PREFIX' ? 'G01, G02…' : '001, 002…'}
                    </button>
                  ))}
                </div>
              )}

              {/* Default Sharing */}
              <div>
                <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Most Common Sharing (Applied to all rooms initially)
                </span>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                  {SHARING_TIERS.map((tier) => (
                    <button
                      key={tier}
                      type="button"
                      onClick={() => setDefaultSharing(tier)}
                      className={`min-h-[44px] rounded-xl border px-2 py-2 text-center text-xs font-bold transition-colors ${
                        defaultSharing === tier
                          ? 'border-emerald-500 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-900'
                      }`}
                    >
                      {tier}-Sharing
                    </button>
                  ))}
                </div>
              </div>

              {/* Rent per sharing */}
              <div>
                <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Monthly Rent per Bed by Sharing (₹)
                </span>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  {SHARING_TIERS.map((tier) => (
                    <div
                      key={tier}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/60"
                    >
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        {tier}-Sh
                      </span>
                      <input
                        type="number"
                        min={1000}
                        max={200000}
                        step={500}
                        value={rentBySharing[tier] ?? 6000}
                        onChange={(e) => {
                          const val = Math.max(1000, Number(e.target.value) || 1000);
                          setRentBySharing((prev) => ({ ...prev, [tier]: val }));
                        }}
                        aria-label={`Monthly rent for ${tier}-sharing room`}
                        className="h-9 w-24 rounded-lg border border-slate-300 bg-white px-2 text-right font-mono text-sm text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* AC / Bath defaults */}
              <div className="flex flex-wrap gap-4">
                <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={defaultAc}
                    onChange={(e) => setDefaultAc(e.target.checked)}
                    className="h-4 w-4 rounded accent-emerald-600"
                  />
                  AC Rooms by default
                </label>
                <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={defaultAttachedBath}
                    onChange={(e) => setDefaultAttachedBath(e.target.checked)}
                    className="h-4 w-4 rounded accent-emerald-600"
                  />
                  Attached Bath by default
                </label>
              </div>

              {/* Live preview box */}
              <div
                className={`rounded-xl border px-3.5 py-3 text-xs ${
                  !rangeValid || exceedsMaxRooms
                    ? 'border-rose-400/50 bg-rose-50 text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/30 dark:text-rose-200'
                    : 'border-emerald-500/35 bg-emerald-50/70 text-emerald-900 dark:border-emerald-500/35 dark:bg-emerald-950/30 dark:text-emerald-200'
                }`}
              >
                {!rangeValid ? (
                  'Check floor & room range: Ending value must be greater than or equal to Starting value.'
                ) : exceedsMaxRooms ? (
                  `Too many rooms in one batch (${estimatedTotal}). Maximum is 500 rooms per setup batch.`
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Preview:{' '}
                      <strong className="font-semibold">
                        {endFloor - startFloor + 1} floors × {endRoomNum - startRoomNum + 1} rooms ={' '}
                        {estimatedTotal} rooms
                      </strong>{' '}
                      ({previewFirstRoom} to {previewLastRoom})
                    </span>
                    <span className="font-mono font-semibold">
                      {estimatedTotal * defaultSharing} beds @ {defaultSharing}-Sh
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              {/* Paint Brush Toolbar */}
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/70">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                    Paint Brush Mode
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Tap a room, or tap a column header (#01) to paint all floors at once
                  </span>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {SHARING_TIERS.map((tier) => {
                    const active = activeBrush.kind === 'SHARING' && activeBrush.sharing === tier;
                    return (
                      <button
                        key={tier}
                        type="button"
                        onClick={() => setActiveBrush({ kind: 'SHARING', sharing: tier })}
                        className={`min-h-[38px] rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors ${
                          active
                            ? 'border-emerald-500 bg-emerald-600 text-white shadow-sm'
                            : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800'
                        }`}
                      >
                        {tier}-Sh
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => {
                      setInspectedCellKey(null);
                      setActiveBrush({ kind: 'AC' });
                    }}
                    className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors ${
                      activeBrush.kind === 'AC'
                        ? 'border-sky-500 bg-sky-600 text-white shadow-sm'
                        : 'border-slate-300 bg-white text-sky-700 hover:bg-sky-50 dark:border-slate-700 dark:bg-slate-950 dark:text-sky-300 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Snowflake className="h-3.5 w-3.5" />
                    AC
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setInspectedCellKey(null);
                      setActiveBrush({ kind: 'NON_AC' });
                    }}
                    className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors ${
                      activeBrush.kind === 'NON_AC'
                        ? 'border-slate-600 bg-slate-700 text-white shadow-sm dark:border-slate-400 dark:bg-slate-200 dark:text-slate-950'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800'
                    }`}
                  >
                    Non-AC
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setActiveBrush({
                        kind: 'MANAGEMENT',
                        purpose: mgmtPurpose,
                        note: mgmtNote,
                      })
                    }
                    className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors ${
                      activeBrush.kind === 'MANAGEMENT'
                        ? 'border-indigo-500 bg-indigo-600 text-white shadow-sm'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Shield className="h-3.5 w-3.5" />
                    Management
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveBrush({ kind: 'REMOVE' })}
                    className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors ${
                      activeBrush.kind === 'REMOVE'
                        ? 'border-rose-500 bg-rose-600 text-white shadow-sm'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Eraser className="h-3.5 w-3.5" />
                    Remove
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveBrush({ kind: 'INSPECT' })}
                    className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors ${
                      activeBrush.kind === 'INSPECT'
                        ? 'border-amber-500 bg-amber-500 text-slate-950 shadow-sm'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800'
                    }`}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    Edit Room
                  </button>
                </div>

                {activeBrush.kind === 'INSPECT' && (
                  <p className="mt-2 text-xs text-amber-800 dark:text-amber-200">
                    {inspectedCell
                      ? `Editing Room ${inspectedCell.roomNumber} below — or tap any room chip to switch.`
                      : 'Tap any room in the grid below to customize AC / Non-AC, sharing, rent, or bath.'}
                  </p>
                )}

                {activeBrush.kind === 'MANAGEMENT' && (
                  <div className="mt-2.5 grid grid-cols-1 gap-2 border-t border-slate-200 pt-2.5 sm:grid-cols-2 dark:border-slate-800">
                    <select
                      aria-label="Management room purpose"
                      value={mgmtPurpose}
                      onChange={(e) => setMgmtPurpose(e.target.value as ManagementPurpose)}
                      className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    >
                      {MANAGEMENT_PURPOSES.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      maxLength={80}
                      placeholder="Optional note (e.g. Ramesh – Warden)"
                      value={mgmtNote}
                      onChange={(e) => setMgmtNote(e.target.value)}
                      className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                )}
              </div>

              {inspectedCell && (
                <div className="rounded-2xl border border-amber-400/60 bg-amber-50/75 p-3 dark:border-amber-500/40 dark:bg-amber-950/25">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                        Room {inspectedCell.roomNumber}
                      </span>
                      <span className="rounded-full bg-white/80 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-900 dark:text-slate-300">
                        {inspectedCell.floorLabel}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setInspectedCellKey(null)}
                      className="rounded-lg px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-black/5 dark:text-slate-300 dark:hover:bg-white/10"
                    >
                      Done
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        updateSingleCell(inspectedCell.key, (c) => ({ ...c, isAc: !c.isAc }))
                      }
                      className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border px-3 py-1 text-xs font-bold ${
                        inspectedCell.isAc
                          ? 'border-sky-500 bg-sky-600 text-white'
                          : 'border-slate-300 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200'
                      }`}
                    >
                      <Snowflake className="h-3.5 w-3.5" />
                      {inspectedCell.isAc ? 'AC Room' : 'Non-AC Room'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateSingleCell(inspectedCell.key, (c) => ({
                          ...c,
                          attachedBath: !c.attachedBath,
                        }))
                      }
                      className={`min-h-[36px] rounded-xl border px-3 py-1 text-xs font-semibold ${
                        inspectedCell.attachedBath
                          ? 'border-emerald-500 bg-emerald-600 text-white'
                          : 'border-slate-300 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200'
                      }`}
                    >
                      {inspectedCell.attachedBath ? 'Attached Bath' : 'Common Bath'}
                    </button>
                    {inspectedCell.roomCategory === 'RENTABLE' && (
                      <>
                        <select
                          aria-label={`Sharing for room ${inspectedCell.roomNumber}`}
                          value={inspectedCell.sharingCapacity}
                          onChange={(e) => {
                            const nextSh = Number(e.target.value);
                            updateSingleCell(inspectedCell.key, (c) => ({
                              ...c,
                              sharingCapacity: nextSh,
                              defaultMonthlyRent:
                                rentBySharing[nextSh] ?? c.defaultMonthlyRent,
                            }));
                          }}
                          className="h-9 rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                        >
                          {SHARING_TIERS.map((tier) => (
                            <option key={tier} value={tier}>
                              {tier}-Sharing
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                            ₹
                          </span>
                          <input
                            type="number"
                            min={1000}
                            max={200000}
                            step={500}
                            aria-label={`Monthly rent for room ${inspectedCell.roomNumber}`}
                            value={inspectedCell.defaultMonthlyRent}
                            onChange={(e) => {
                              const nextRent = Math.max(1000, Number(e.target.value) || 1000);
                              updateSingleCell(inspectedCell.key, (c) => ({
                                ...c,
                                defaultMonthlyRent: nextRent,
                              }));
                            }}
                            className="h-9 w-24 rounded-xl border border-slate-300 bg-white px-2 text-right font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                          />
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Matrix Grid */}
              <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/40">
                <div className="inline-block min-w-full align-middle">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900">
                        <th className="sticky left-0 z-10 min-w-[92px] bg-slate-50 px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:bg-slate-900 dark:text-slate-400">
                          Floor
                        </th>
                        {slotHeaders.map((col) => (
                          <th key={col.slotIndex} className="px-1 py-1.5 text-center">
                            <button
                              type="button"
                              onClick={() => handleColumnClick(col.slotIndex)}
                              title={`Apply brush to column ${col.slotLabel} across all floors`}
                              className="inline-flex min-h-[34px] min-w-[60px] flex-col items-center justify-center rounded-lg border border-slate-300/80 bg-white px-2 py-1 text-[11px] font-bold text-slate-700 transition-colors hover:border-emerald-500 hover:bg-emerald-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:border-emerald-500 dark:hover:bg-emerald-950/40"
                            >
                              <span>{col.slotLabel}</span>
                              <span className="text-[9px] font-medium text-emerald-600 dark:text-emerald-400">
                                all
                              </span>
                            </button>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {floorNumbersInGrid.map((floorNum) => {
                        const rowCells = gridCells
                          .filter((c) => c.floorNumber === floorNum)
                          .sort((a, b) => a.slotIndex - b.slotIndex);
                        const floorDisplay = formatFloorDisplayName(floorNum);
                        return (
                          <tr key={floorNum}>
                            <td className="sticky left-0 z-10 bg-white px-2 py-2 dark:bg-slate-950">
                              <button
                                type="button"
                                onClick={() => handleFloorClick(floorNum)}
                                title={`Apply brush to all rooms on ${floorDisplay}`}
                                className="flex min-h-[48px] w-full flex-col items-start justify-center rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-left text-xs font-bold text-slate-800 transition-colors hover:border-emerald-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
                              >
                                <span className="truncate">{floorDisplay.replace(' Floor', '')}</span>
                                <span className="text-[10px] font-normal text-slate-500 dark:text-slate-400">
                                  All row
                                </span>
                              </button>
                            </td>
                            {rowCells.map((cell) => {
                              if (cell.existsInDb) {
                                return (
                                  <td key={cell.key} className="p-1">
                                    <div
                                      title="Room already exists and will not be overwritten"
                                      className="flex min-h-[54px] min-w-[62px] flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-100/70 px-1.5 py-1 text-center opacity-60 dark:border-slate-800 dark:bg-slate-900/70"
                                    >
                                      <span className="font-mono text-xs font-bold text-slate-600 dark:text-slate-400">
                                        {cell.roomNumber}
                                      </span>
                                      <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-slate-500">
                                        <Lock className="h-2.5 w-2.5" />
                                        Exists
                                      </span>
                                    </div>
                                  </td>
                                );
                              }

                              if (cell.removed) {
                                return (
                                  <td key={cell.key} className="p-1">
                                    <button
                                      type="button"
                                      onClick={() => handleCellClick(cell.key)}
                                      className="flex min-h-[54px] min-w-[62px] w-full flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-transparent px-1.5 py-1 text-center text-slate-400 transition-colors hover:border-emerald-500 hover:text-emerald-600 dark:border-slate-700 dark:text-slate-500"
                                    >
                                      <span className="font-mono text-xs line-through">
                                        {cell.roomNumber}
                                      </span>
                                      <span className="text-[10px]">Removed</span>
                                    </button>
                                  </td>
                                );
                              }

                              if (cell.roomCategory === 'MANAGEMENT') {
                                return (
                                  <td key={cell.key} className="p-1">
                                    <button
                                      type="button"
                                      onClick={() => handleCellClick(cell.key)}
                                      className={`flex min-h-[58px] min-w-[66px] w-full flex-col items-center justify-center rounded-xl border border-indigo-400/60 bg-indigo-50 px-1.5 py-1 text-center transition-colors hover:border-indigo-500 dark:border-indigo-500/45 dark:bg-indigo-950/40 ${
                                        inspectedCellKey === cell.key ? 'ring-2 ring-amber-400' : ''
                                      }`}
                                    >
                                      <span className="font-mono text-xs font-bold text-indigo-900 dark:text-indigo-200">
                                        {cell.roomNumber}
                                      </span>
                                      <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                                        <Shield className="h-2.5 w-2.5" />
                                        Mgmt
                                      </span>
                                      {cell.isAc && (
                                        <span className="mt-0.5 rounded bg-sky-500/15 px-1 text-[9px] font-bold text-sky-700 dark:text-sky-300">
                                          AC
                                        </span>
                                      )}
                                    </button>
                                  </td>
                                );
                              }

                              return (
                                <td key={cell.key} className="p-1">
                                  <button
                                    type="button"
                                    onClick={() => handleCellClick(cell.key)}
                                    className={`flex min-h-[58px] min-w-[66px] w-full flex-col items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-50/75 px-1.5 py-1 text-center transition-colors hover:border-emerald-500 hover:bg-emerald-100/80 dark:border-emerald-500/35 dark:bg-emerald-950/35 dark:hover:bg-emerald-900/40 ${
                                      inspectedCellKey === cell.key ? 'ring-2 ring-amber-400' : ''
                                    }`}
                                  >
                                    <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                                      {cell.roomNumber}
                                    </span>
                                    <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                                      {cell.sharingCapacity}-Sh
                                    </span>
                                    <span
                                      className={`mt-0.5 rounded px-1 text-[9px] font-bold ${
                                        cell.isAc
                                          ? 'bg-sky-500/20 text-sky-800 dark:bg-sky-500/25 dark:text-sky-200'
                                          : 'text-slate-500 dark:text-slate-400'
                                      }`}
                                    >
                                      {cell.isAc ? 'AC' : 'Non-AC'}
                                    </span>
                                  </button>
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Live Summary Strip */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900">
                <span className="font-semibold text-slate-800 dark:text-slate-100">
                  {summary.floorsCount} Floors · {summary.rentableRoomsCount} Rentable (
                  {summary.totalBedsCount} Beds) · {summary.managementRoomsCount} Mgmt ·{' '}
                  {summary.acRoomsCount} AC / {summary.nonAcRoomsCount} Non-AC
                </span>
                {summary.skippedExistingCount > 0 && (
                  <span className="text-slate-500 dark:text-slate-400">
                    {summary.skippedExistingCount} existing skipped
                  </span>
                )}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-800 dark:bg-slate-900/60">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <Building2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                    Rentable Inventory
                  </div>
                  <div className="mt-1.5 font-mono text-xl font-bold text-slate-900 dark:text-white">
                    {summary.rentableRoomsCount} Rooms
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300">
                    Across {summary.floorsCount} floor{summary.floorsCount === 1 ? '' : 's'}
                  </div>
                </div>

                <div className="rounded-2xl border border-emerald-500/35 bg-emerald-50/75 p-4 dark:border-emerald-500/35 dark:bg-emerald-950/30">
                  <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                    <BedDouble className="h-4 w-4" />
                    Total Billable Beds
                  </div>
                  <div className="mt-1.5 font-mono text-xl font-bold text-emerald-900 dark:text-emerald-200">
                    {summary.totalBedsCount} Beds
                  </div>
                  <div className="text-xs text-emerald-800/80 dark:text-emerald-300/80">
                    Ready for admission &amp; rent billing
                  </div>
                </div>

                <div className="rounded-2xl border border-indigo-400/40 bg-indigo-50/70 p-4 dark:border-indigo-500/35 dark:bg-indigo-950/30">
                  <div className="flex items-center gap-2 text-xs font-semibold text-indigo-800 dark:text-indigo-300">
                    <Shield className="h-4 w-4" />
                    Management Rooms
                  </div>
                  <div className="mt-1.5 font-mono text-xl font-bold text-indigo-900 dark:text-indigo-200">
                    {summary.managementRoomsCount} Rooms
                  </div>
                  <div className="text-xs text-indigo-800/80 dark:text-indigo-300/80">
                    Non-billable • 0 beds counted
                  </div>
                </div>
              </div>

              {summary.sharingBreakdown.length > 0 && (
                <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Sharing Breakdown
                  </h3>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {summary.sharingBreakdown.map((tier) => (
                      <div
                        key={tier.sharing}
                        className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
                      >
                        {tier.rooms} × {tier.sharing}-Sharing ={' '}
                        <span className="font-mono text-emerald-700 dark:text-emerald-400">
                          {tier.beds} Beds
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {summary.managementRoomsCount > 0 && (
                <div className="rounded-2xl border border-indigo-300/60 bg-indigo-50/50 p-4 dark:border-indigo-500/30 dark:bg-indigo-950/20">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                    Management / Internal Rooms
                  </h3>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {gridCells
                      .filter(
                        (c) => !c.existsInDb && !c.removed && c.roomCategory === 'MANAGEMENT'
                      )
                      .map((c) => (
                        <span
                          key={c.key}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-white px-2.5 py-1 text-xs font-semibold text-indigo-900 dark:border-indigo-700 dark:bg-slate-900 dark:text-indigo-200"
                        >
                          <Shield className="h-3 w-3 text-indigo-500" />
                          Room {c.roomNumber} · {formatManagementPurposeLabel(c.managementPurpose)}
                        </span>
                      ))}
                  </div>
                </div>
              )}

              {summary.skippedExistingCount > 0 && (
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Note: {summary.skippedExistingCount} room number
                  {summary.skippedExistingCount === 1 ? '' : 's'} already exist in this hostel and
                  will be safely skipped without modifying current tenants or beds.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur sm:px-6 dark:border-slate-800 dark:bg-slate-950/95">
          {step === 1 ? (
            <>
              <button
                type="button"
                onClick={handleResetAndClose}
                className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-900"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!rangeValid || exceedsMaxRooms}
                onClick={generateAndGoToStep2}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Next: Paint Exceptions
                <ArrowRight className="h-4 w-4" />
              </button>
            </>
          ) : step === 2 ? (
            <>
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-900"
              >
                <ArrowLeft className="h-4 w-4" />
                Back
              </button>
              <button
                type="button"
                disabled={summary.activeNewRoomsCount === 0}
                onClick={() => setStep(3)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Review ({summary.activeNewRoomsCount} rooms)
                <ArrowRight className="h-4 w-4" />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setStep(2)}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-900"
              >
                <ArrowLeft className="h-4 w-4" />
                Edit Grid
              </button>
              <button
                type="button"
                disabled={submitting || summary.activeNewRoomsCount === 0}
                onClick={handleSubmitBulkCreate}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <Sparkles className="h-4 w-4 animate-spin" />
                    Creating…
                  </>
                ) : (
                  <>
                    <Check className="h-4 w-4" />
                    Create {summary.activeNewRoomsCount} Rooms &amp; {summary.totalBedsCount} Beds
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>
    </AccessibleModal>
  );
}
