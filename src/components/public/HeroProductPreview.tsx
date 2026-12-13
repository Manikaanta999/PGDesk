import { useState } from 'react';
import {
  BedDouble,
  Check,
  CheckCheck,
  IndianRupee,
  MessageCircle,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';

type HeroTab = 'beds' | 'upi' | 'whatsapp';

interface BedRoomSample {
  id: string;
  room: string;
  sharing: string;
  status: 'OCCUPIED' | 'EMPTY' | 'NOTICE';
  statusLabel: string;
  rent: string;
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
    occupant: 'Kiran Kumar · Sai Charan',
    meta: 'Rent Paid · KYC Encrypted',
  },
  {
    id: '102',
    room: 'Room 102',
    sharing: '2-Sharing Non-AC',
    status: 'EMPTY',
    statusLabel: '1 Bed Empty',
    rent: '₹6,500',
    occupant: 'Suresh K. (Bed A) · Bed B Available',
    meta: 'Ready for immediate move-in',
  },
  {
    id: '103',
    room: 'Room 103',
    sharing: '3-Sharing Non-AC',
    status: 'OCCUPIED',
    statusLabel: '3/3 Occupied',
    rent: '₹5,800',
    occupant: 'Manoj, Ajay & Deepak',
    meta: 'All December invoices settled',
  },
  {
    id: '204',
    room: 'Room 204',
    sharing: '2-Sharing Non-AC',
    status: 'NOTICE',
    statusLabel: 'Notice Period',
    rent: '₹6,500',
    occupant: 'Ramesh Babu (Vacating 31 Dec)',
    meta: 'Available to book for next month',
  },
];

export function HeroProductPreview() {
  const [activeTab, setActiveTab] = useState<HeroTab>('beds');
  const [selectedRoomId, setSelectedRoomId] = useState<string>('102');
  const [receiptApproved, setReceiptApproved] = useState(false);
  const [alertKind, setAlertKind] = useState<'DUE' | 'OVERDUE'>('DUE');

  const selectedRoom = BED_ROOMS.find((r) => r.id === selectedRoomId) ?? null;

  return (
    <div className="rounded-3xl border border-slate-200/95 bg-white/95 p-3 shadow-[0_16px_42px_-10px_rgba(6,95,70,0.14)] backdrop-blur-md sm:p-4 dark:border-slate-800 dark:bg-slate-900/95">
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

        {/* Interactive Switchable Tabs */}
        <div
          role="tablist"
          aria-label="Live product preview tabs"
          className="inline-flex rounded-full border border-slate-200 bg-slate-100/80 p-0.5 dark:border-slate-700 dark:bg-slate-950"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'beds'}
            onClick={() => setActiveTab('beds')}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-all sm:px-3 sm:text-xs ${
              activeTab === 'beds'
                ? 'bg-[#065F46] text-white shadow-2xs'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            <BedDouble className="h-3.5 w-3.5" />
            <span>Bed Map</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'upi'}
            onClick={() => setActiveTab('upi')}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-all sm:px-3 sm:text-xs ${
              activeTab === 'upi'
                ? 'bg-[#065F46] text-white shadow-2xs'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            <IndianRupee className="h-3.5 w-3.5" />
            <span>UPI Verify</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'whatsapp'}
            onClick={() => setActiveTab('whatsapp')}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-all sm:px-3 sm:text-xs ${
              activeTab === 'whatsapp'
                ? 'bg-[#065F46] text-white shadow-2xs'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            <MessageCircle className="h-3.5 w-3.5" />
            <span>WhatsApp</span>
          </button>
        </div>
      </div>

      {/* Tab Panel Body */}
      <div className="mt-3 min-h-[268px]">
        {activeTab === 'beds' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Click any room to inspect live resident &amp; bed status</span>
              <span className="font-mono font-semibold text-[#065F46] tabular-nums dark:text-emerald-400">
                92% Full · 1 Empty
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {BED_ROOMS.map((room) => {
                const isSelected = selectedRoomId === room.id;
                return (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => setSelectedRoomId(isSelected ? '' : room.id)}
                    aria-pressed={isSelected}
                    className={`rounded-xl border p-3 text-left transition-all ${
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
                            ? 'bg-emerald-100 text-emerald-800 shadow-[0_0_10px_rgba(16,185,129,0.28)] dark:bg-emerald-900/70 dark:text-emerald-300'
                            : room.status === 'NOTICE'
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-300'
                              : 'bg-slate-200/80 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {room.statusLabel}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{room.sharing}</p>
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
                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      receiptApproved
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                        : 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                    }`}
                  >
                    {receiptApproved ? 'PAID · Verified' : 'UPI Proof Uploaded'}
                  </span>
                </div>
              </div>

              <div className="mt-3 flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-[#10B981]" />
                  <span>PhonePe Screenshot · Encrypted Proof Ready</span>
                </span>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">FY-26-27/041</span>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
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
                Template Preview
              </span>
              <div className="inline-flex rounded-full border border-slate-200 bg-slate-100 p-0.5 text-[11px] font-semibold dark:border-slate-700 dark:bg-slate-950">
                <button
                  type="button"
                  onClick={() => setAlertKind('DUE')}
                  className={`rounded-full px-2.5 py-0.5 transition-colors ${
                    alertKind === 'DUE' ? 'bg-white text-[#065F46] shadow-2xs dark:bg-slate-800 dark:text-emerald-300' : 'text-slate-500'
                  }`}
                >
                  Before Due
                </button>
                <button
                  type="button"
                  onClick={() => setAlertKind('OVERDUE')}
                  className={`rounded-full px-2.5 py-0.5 transition-colors ${
                    alertKind === 'OVERDUE' ? 'bg-white text-rose-700 shadow-2xs dark:bg-slate-800 dark:text-rose-300' : 'text-slate-500'
                  }`}
                >
                  Overdue
                </button>
              </div>
            </div>

            <div className="rounded-2xl border border-[#0F3D34] bg-[#062822] p-4 text-white">
              <div className="flex items-center justify-between text-[11px] text-emerald-300/90">
                <span>Meta WhatsApp Cloud API · Connected</span>
                <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 font-semibold text-emerald-300">
                  {alertKind === 'DUE' ? 'Delivered' : 'Priority Alert'}
                </span>
              </div>
              <div className="mt-3 rounded-xl bg-[#0B141A] p-3 text-xs leading-relaxed text-slate-200">
                <p className="font-semibold text-emerald-400">Sri Sai Boys Hostel · Brodipet</p>
                <p className="mt-1">
                  {alertKind === 'DUE'
                    ? 'Hello Suresh, your monthly rent invoice INV-26-048 of ₹6,500 for Room 102 is due on 05 Dec. Pay via UPI and upload your reference inside Student Portal.'
                    : 'Reminder: Invoice INV-26-048 (₹6,500) is past its due date. Please clear your hostel dues today or reply inside Student Portal.'}
                </p>
                <div className="mt-2 flex items-center justify-end gap-1 text-[10px] text-sky-400">
                  <span>09:05 AM</span>
                  <CheckCheck className="h-3.5 w-3.5" />
                </div>
              </div>
              <p className="mt-2.5 text-[11px] text-emerald-200/80">
                Sent → Delivered → Read tracking · Reply STOP to opt out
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
            92% · 1 Free
          </p>
        </div>
        <div className="rounded-xl bg-[#FAFCFB] px-3 py-2 dark:bg-slate-950">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Monthly Rent
          </p>
          <p className="font-mono text-xs font-bold text-slate-900 tabular-nums sm:text-sm dark:text-white">
            ₹1,48,500
          </p>
        </div>
        <div className="rounded-xl bg-[#FAFCFB] px-3 py-2 dark:bg-slate-950">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Net Margin
          </p>
          <p className="font-mono text-xs font-bold text-[#10B981] tabular-nums sm:text-sm dark:text-emerald-400">
            +₹1,14,300
          </p>
        </div>
      </div>
    </div>
  );
}
