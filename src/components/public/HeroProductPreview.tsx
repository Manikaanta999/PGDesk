import { useEffect, useState } from 'react';
import {
  BedDouble,
  Check,
  CheckCheck,
  IndianRupee,
  MessageCircle,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';

type HeroTab = 'beds' | 'upi' | 'whatsapp';
type BedFilter = 'ALL' | 'EMPTY' | 'NOTICE';

interface BedRoomSample {
  id: string;
  room: string;
  sharing: string;
  status: 'OCCUPIED' | 'EMPTY' | 'NOTICE';
  statusLabel: string;
  rent: string;
  beds: Array<'OCCUPIED' | 'EMPTY' | 'NOTICE'>;
  occupant: string;
  meta: string;
}

const BED_ROOMS: BedRoomSample[] = [
  {
    id: '101',
    room: 'Room 101',
    sharing: '2-Sharing AC',
    status: 'OCCUPIED',
    statusLabel: '2/2 Occupied',
    rent: '₹7,500',
    beds: ['OCCUPIED', 'OCCUPIED'],
    occupant: 'Kiran Kumar · Sai Charan',
    meta: 'Rent Paid · KYC Encrypted',
  },
  {
    id: '102',
    room: 'Room 102',
    sharing: '2-Sharing Non-AC',
    status: 'EMPTY',
    statusLabel: '1 Vacant',
    rent: '₹6,500',
    beds: ['OCCUPIED', 'EMPTY'],
    occupant: 'Suresh K. (Bed A) · Bed B Vacant',
    meta: 'Ready for immediate move-in',
  },
  {
    id: '103',
    room: 'Room 103',
    sharing: '3-Sharing Non-AC',
    status: 'OCCUPIED',
    statusLabel: '3/3 Occupied',
    rent: '₹5,800',
    beds: ['OCCUPIED', 'OCCUPIED', 'OCCUPIED'],
    occupant: 'Manoj, Ajay & Deepak',
    meta: 'All December invoices Paid',
  },
  {
    id: '204',
    room: 'Room 204',
    sharing: '2-Sharing Non-AC',
    status: 'NOTICE',
    statusLabel: 'On Notice',
    rent: '₹6,500',
    beds: ['OCCUPIED', 'NOTICE'],
    occupant: 'Ramesh Babu (Vacating 31 Dec)',
    meta: 'Pre-bookable for January',
  },
];

const UPI_TICKS = ['Queued', 'UPI Verified', 'Receipt Sent'] as const;

export function HeroProductPreview() {
  const [activeTab, setActiveTab] = useState<HeroTab>('beds');
  const [bedFilter, setBedFilter] = useState<BedFilter>('ALL');
  const [selectedRoomId, setSelectedRoomId] = useState<string>('102');
  const [receiptApproved, setReceiptApproved] = useState(false);
  const [tickStage, setTickStage] = useState<number>(0);
  const [alertKind, setAlertKind] = useState<'DUE' | 'OVERDUE'>('DUE');

  useEffect(() => {
    if (!receiptApproved) {
      setTickStage(0);
      return;
    }
    setTickStage(1);
    const timer = setTimeout(() => {
      setTickStage(2);
    }, 260);
    return () => clearTimeout(timer);
  }, [receiptApproved]);

  const visibleRooms = BED_ROOMS.filter((room) =>
    bedFilter === 'ALL' ? true : room.status === bedFilter
  );
  const selectedRoom =
    visibleRooms.find((r) => r.id === selectedRoomId) ?? visibleRooms[0] ?? null;

  return (
    <div className="rounded-3xl border border-slate-200/95 bg-white/95 p-3 shadow-[0_18px_46px_-12px_rgba(6,95,70,0.16)] backdrop-blur-md sm:p-4 dark:border-slate-800 dark:bg-slate-900/95">
      {/* Aligned Snapshot Frame Pill Header */}
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50/70 px-2.5 py-0.5 text-[#065F46] dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300">
          <BedDouble className="h-3 w-3 text-[#10B981]" />
          <span>Live Bed Map &amp; UPI Check</span>
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-[#FAFCFB] px-2.5 py-0.5 text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200">
          <Smartphone className="h-3 w-3 text-[#065F46] dark:text-emerald-400" />
          <span>Owner + Warden + Resident Portal</span>
        </span>
      </div>

      {/* Mini App Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <span className="relative flex h-2.5 w-2.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#10B981]" />
          </span>
          <span className="font-display text-xs font-bold text-slate-900 sm:text-sm dark:text-white">
            Live Hostel Snapshot
          </span>
          <span className="hidden rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 sm:inline dark:bg-slate-800 dark:text-slate-300">
            Sri Sai Boys · Brodipet
          </span>
        </div>

        {/* Interactive Switchable Mini-Tabs */}
        <div
          role="tablist"
          aria-label="Live product preview tabs"
          className="inline-flex rounded-full border border-slate-200 bg-slate-100/80 p-0.5 dark:border-slate-700 dark:bg-slate-950"
        >
          {(
            [
              { id: 'beds', label: 'Bed Map', icon: BedDouble },
              { id: 'upi', label: 'UPI Verify', icon: IndianRupee },
              { id: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-all duration-200 sm:px-3 sm:text-xs ${
                  active
                    ? 'bg-[#065F46] text-white shadow-xs scale-[1.01]'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab Panel Body */}
      <div key={activeTab} className="pg-stage-enter mt-3 min-h-[282px]">
        {activeTab === 'beds' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="group"
                aria-label="Filter rooms by bed status"
                className="inline-flex rounded-full border border-slate-200 bg-[#FAFCFB] p-0.5 text-[11px] font-semibold dark:border-slate-800 dark:bg-slate-950"
              >
                {(
                  [
                    { id: 'ALL', label: 'All (4)' },
                    { id: 'EMPTY', label: 'Vacant (1)' },
                    { id: 'NOTICE', label: 'Notice (1)' },
                  ] as const
                ).map((filter) => (
                  <button
                    key={filter.id}
                    type="button"
                    aria-pressed={bedFilter === filter.id}
                    onClick={() => {
                      setBedFilter(filter.id);
                      const firstMatch = BED_ROOMS.find((r) =>
                        filter.id === 'ALL' ? true : r.status === filter.id
                      );
                      if (firstMatch) setSelectedRoomId(firstMatch.id);
                    }}
                    className={`rounded-full px-2.5 py-0.5 transition-all duration-150 ${
                      bedFilter === filter.id
                        ? 'bg-[#065F46] text-white shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                    }`}
                  >
                    {filter.label}
                  </button>
                ))}
              </div>

              <span className="font-mono text-[11px] font-semibold text-[#065F46] tabular-nums dark:text-emerald-400">
                Tap room to inspect
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {visibleRooms.map((room) => {
                const isSelected = selectedRoom?.id === room.id;
                return (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => setSelectedRoomId(isSelected ? '' : room.id)}
                    aria-pressed={isSelected}
                    className={`pg-stage-enter rounded-xl border p-3 text-left transition-all duration-150 ${
                      room.status === 'EMPTY'
                        ? isSelected
                          ? 'border-emerald-500 bg-emerald-50/70 ring-2 ring-emerald-500/20 dark:border-emerald-500 dark:bg-emerald-950/50'
                          : 'border-emerald-200 bg-emerald-50/40 hover:border-emerald-400 dark:border-emerald-900/70 dark:bg-emerald-950/30'
                        : room.status === 'NOTICE'
                          ? isSelected
                            ? 'border-amber-400 bg-amber-50/70 ring-2 ring-amber-400/25 dark:border-amber-500 dark:bg-amber-950/40'
                            : 'border-amber-200/90 bg-amber-50/40 hover:border-amber-400 dark:border-amber-900/60 dark:bg-amber-950/20'
                          : isSelected
                            ? 'border-[#065F46] bg-slate-50 ring-2 ring-emerald-500/20 dark:border-emerald-500 dark:bg-slate-800/80'
                            : 'border-slate-200 bg-[#FAFCFB] hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-sm font-bold text-slate-900 dark:text-white">
                        {room.room}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          room.status === 'EMPTY'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-300'
                            : room.status === 'NOTICE'
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-300'
                              : 'bg-slate-200/80 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {room.statusLabel}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">{room.sharing}</span>
                      <span className="inline-flex items-center gap-1" aria-hidden="true">
                        {room.beds.map((b, idx) => (
                          <span
                            key={idx}
                            className={`h-2 w-2 rounded-full ${
                              b === 'EMPTY'
                                ? 'bg-[#10B981]'
                                : b === 'NOTICE'
                                  ? 'bg-amber-500'
                                  : 'bg-slate-400 dark:bg-slate-500'
                            }`}
                          />
                        ))}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-xs font-semibold text-slate-800 tabular-nums dark:text-slate-200">
                      {room.rent}/bed
                    </p>
                  </button>
                );
              })}
            </div>

            {selectedRoom ? (
              <div className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-[#FAFCFB] p-3 dark:border-slate-800 dark:bg-slate-950">
                <div>
                  <p className="text-xs font-bold text-[#065F46] dark:text-emerald-400">
                    {selectedRoom.room} · {selectedRoom.sharing}
                  </p>
                  <p className="mt-0.5 text-xs font-semibold text-slate-900 dark:text-white">
                    {selectedRoom.occupant}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    {selectedRoom.meta}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedRoomId('')}
                  aria-label="Close room preview"
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-200 p-3 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                Select any room tile above to view resident allocation &amp; rent tariff.
              </div>
            )}
          </div>
        )}

        {activeTab === 'upi' && (
          <div className="space-y-3">
            <div className="rounded-xl border border-slate-200 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950">
              <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 pb-3 dark:border-slate-800">
                <div>
                  <p className="font-mono text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    INV-26-048 · UTR #482910
                  </p>
                  <p className="mt-1 font-display text-base font-bold text-slate-900 dark:text-white">
                    Suresh K. · Room 102
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-mono text-lg font-extrabold text-slate-900 tabular-nums dark:text-white">
                    ₹6,500
                  </p>
                  <span
                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold transition-colors ${
                      receiptApproved
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                        : 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                    }`}
                  >
                    {receiptApproved ? 'Paid · Verified' : 'Pending Check'}
                  </span>
                </div>
              </div>

              {/* Animated Status-Tick Progression */}
              <div className="mt-3 grid grid-cols-3 gap-1.5" aria-label="Receipt approval progression">
                {UPI_TICKS.map((stepLabel, idx) => {
                  const done = tickStage >= idx;
                  return (
                    <div
                      key={stepLabel}
                      className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-all duration-200 ${
                        done
                          ? 'border-emerald-200 bg-emerald-50 text-[#065F46] dark:border-emerald-800/80 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'border-slate-200 bg-white text-slate-400 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-500'
                      }`}
                    >
                      <span
                        className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full transition-colors ${
                          done
                            ? 'bg-[#10B981] text-white'
                            : 'bg-slate-200 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                        }`}
                      >
                        <Check className="h-2.5 w-2.5" />
                      </span>
                      <span className="truncate">{stepLabel}</span>
                    </div>
                  );
                })}
              </div>

              <div className="mt-3 flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-[#10B981]" />
                  <span>PhonePe Screenshot · Proof Verified</span>
                </span>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">FY-26-27/041</span>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setReceiptApproved(true)}
                  className={`inline-flex min-h-[42px] flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-all sm:text-sm ${
                    receiptApproved
                      ? 'bg-[#10B981] text-white shadow-xs'
                      : 'bg-[#065F46] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] hover:bg-[#064E3B]'
                  }`}
                >
                  <Check className="h-4 w-4" />
                  <span>
                    {receiptApproved ? '✓ Receipt Sent on WhatsApp' : 'Approve & Send PDF Receipt'}
                  </span>
                </button>
                {receiptApproved && (
                  <button
                    type="button"
                    onClick={() => setReceiptApproved(false)}
                    aria-label="Reset UPI receipt preview"
                    className="inline-flex min-h-[42px] items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Reset</span>
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-950">
                <p className="text-[10px] font-semibold uppercase text-slate-400">Collected</p>
                <p className="font-mono text-xs font-bold text-slate-900 tabular-nums dark:text-white">
                  ₹1,48,500
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-950">
                <p className="text-[10px] font-semibold uppercase text-slate-400">Pending Queue</p>
                <p className="font-mono text-xs font-bold text-amber-700 tabular-nums dark:text-amber-400">
                  {receiptApproved ? '0 Proofs' : '1 Proof'}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-950">
                <p className="text-[10px] font-semibold uppercase text-slate-400">PDF Ledger</p>
                <p className="font-mono text-xs font-bold text-emerald-700 tabular-nums dark:text-emerald-400">
                  Sequential
                </p>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'whatsapp' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                150 Free Monthly Alerts Included
              </span>
              <div className="inline-flex rounded-full border border-slate-200 bg-slate-100 p-0.5 text-[11px] font-semibold dark:border-slate-700 dark:bg-slate-950">
                <button
                  type="button"
                  onClick={() => setAlertKind('DUE')}
                  className={`rounded-full px-2.5 py-0.5 transition-colors ${
                    alertKind === 'DUE'
                      ? 'bg-white text-[#065F46] shadow-2xs dark:bg-slate-800 dark:text-emerald-300'
                      : 'text-slate-500'
                  }`}
                >
                  Before Due
                </button>
                <button
                  type="button"
                  onClick={() => setAlertKind('OVERDUE')}
                  className={`rounded-full px-2.5 py-0.5 transition-colors ${
                    alertKind === 'OVERDUE'
                      ? 'bg-white text-rose-700 shadow-2xs dark:bg-slate-800 dark:text-rose-300'
                      : 'text-slate-500'
                  }`}
                >
                  Overdue
                </button>
              </div>
            </div>

            <div className="rounded-2xl border border-[#0F3D34] bg-[#062822] p-4 text-white">
              <div className="flex items-center justify-between text-[11px] text-emerald-300/90">
                <span>PGMantra Official WhatsApp</span>
                <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 font-semibold text-emerald-300">
                  {alertKind === 'DUE' ? 'Delivered' : 'Overdue Alert'}
                </span>
              </div>
              <div className="mt-3 rounded-xl bg-[#0B141A] p-3 text-xs leading-relaxed text-slate-200">
                <p className="font-semibold text-emerald-400">Sri Sai Boys Hostel · Brodipet</p>
                <p className="mt-1">
                  {alertKind === 'DUE'
                    ? 'Hello Suresh, your monthly rent invoice INV-26-048 of ₹6,500 for Room 102 is due on 05 Dec. Pay via UPI and view your ledger in Resident Portal.'
                    : 'Overdue Notice: Invoice INV-26-048 (₹6,500) is past its due date. Please clear your hostel dues today via Resident Portal.'}
                </p>
                <div className="mt-2 flex items-center justify-end gap-1 text-[10px] text-sky-400">
                  <span>09:05 AM</span>
                  <CheckCheck className="h-3.5 w-3.5" />
                </div>
              </div>
              <p className="mt-2.5 text-[11px] text-emerald-200/80">
                Queued → Delivered → Read · Auto STOP opt-out protection
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Summary Strip */}
      <div className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
        <div className="rounded-xl bg-[#FAFCFB] px-3 py-2 dark:bg-slate-950">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Occupancy
          </p>
          <p className="font-mono text-xs font-bold text-[#065F46] tabular-nums sm:text-sm dark:text-emerald-400">
            92% · 1 Vacant
          </p>
        </div>
        <div className="rounded-xl bg-[#FAFCFB] px-3 py-2 dark:bg-slate-950">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Rent Collected
          </p>
          <p className="font-mono text-xs font-bold text-slate-900 tabular-nums sm:text-sm dark:text-white">
            ₹1,48,500
          </p>
        </div>
        <div className="rounded-xl bg-[#FAFCFB] px-3 py-2 dark:bg-slate-950">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Net In Hand
          </p>
          <p className="font-mono text-xs font-bold text-[#10B981] tabular-nums sm:text-sm dark:text-emerald-400">
            +₹1,14,300
          </p>
        </div>
      </div>
    </div>
  );
}
