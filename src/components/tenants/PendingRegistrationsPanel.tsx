import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Edit3,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import { Select } from '../ui/Select';
import {
  ResidentBillingSetupFields,
  type CurrentMonthBillingStatus,
  type PastDueDraftItem,
  type ResidentBillingSetupValue,
} from './ResidentBillingSetupFields';
import { apiFetch } from '../../lib/api';
import { formatDateIN, formatINR, formatTitleCase } from '../../lib/format';
import { useToast } from '../../context/ToastContext';

export interface PendingRegistrationRow {
  id: number;
  propertyId: number;
  propertyName: string;
  roomId: number | null;
  roomNumber: string | null;
  floorNumber: number | null;
  preferredBedId: number | null;
  name: string;
  phone: string;
  email: string | null;
  collegeOrWorkplace: string;
  joiningMonth: string | null;
  loginType: 'GOOGLE' | 'PASSWORD';
  googleEmail: string | null;
  defaultMonthlyRent: number;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  createdAt: string;
}

export interface RoomCapacityInfo {
  id: number;
  propertyId: number;
  propertyName: string;
  floorNumber: number;
  floorName: string;
  roomNumber: string;
  roomType: string;
  isAc: boolean;
  rentPerBed: number;
  totalBeds: number;
  occupiedBeds: number;
  vacantBedsCount: number;
  pendingCount: number;
  isOverCapacity: boolean;
  availableBeds: Array<{
    id: number;
    bedLabel: string;
    monthlyRentOverride: number | null;
    effectiveRent: number;
  }>;
}

interface CustomApprovalDraft {
  name: string;
  phone: string;
  email: string;
  collegeOrWorkplace: string;
  roomId: number;
  bedId?: number;
  billing: ResidentBillingSetupValue;
  isCustomBilling: boolean;
}

interface PendingRegistrationsPanelProps {
  propertyId?: number;
  onCountChange?: (pendingCount: number) => void;
  onApprovedAny: () => Promise<void> | void;
  onOpenSelfRegSettings: () => void;
}

function getTodayIstYmd(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 330 * 60_000);
  return ist.toISOString().slice(0, 10);
}

export function PendingRegistrationsPanel({
  propertyId,
  onCountChange,
  onApprovedAny,
  onOpenSelfRegSettings,
}: PendingRegistrationsPanelProps) {
  const { showToast } = useToast();
  const todayStr = useMemo(() => getTodayIstYmd(), []);
  const currentYm = todayStr.slice(0, 7);

  const [loading, setLoading] = useState(true);
  const [registrations, setRegistrations] = useState<PendingRegistrationRow[]>([]);
  const [rooms, setRooms] = useState<RoomCapacityInfo[]>([]);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [draftsById, setDraftsById] = useState<Record<number, CustomApprovalDraft>>({});

  // Batch default controls
  const [defaultJoiningMonth, setDefaultJoiningMonth] = useState(currentYm);
  const [defaultCurrentMonthStatus, setDefaultCurrentMonthStatus] = useState<
    'START_NEXT_MONTH' | 'PAID' | 'UNPAID'
  >('START_NEXT_MONTH');

  // Action states
  const [busyId, setBusyId] = useState<number | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Edit & Set Dues drawer
  const [editingReg, setEditingReg] = useState<PendingRegistrationRow | null>(null);
  const [editDraft, setEditDraft] = useState<CustomApprovalDraft | null>(null);

  // Reject modal
  const [rejectTarget, setRejectTarget] = useState<PendingRegistrationRow | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const loadRegistrations = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ status: 'PENDING' });
      if (propertyId) qs.set('propertyId', String(propertyId));
      const res = await apiFetch<{
        registrations: PendingRegistrationRow[];
        rooms: RoomCapacityInfo[];
        summary: { pendingCount: number };
      }>(`/api/registrations?${qs.toString()}`);

      const rows = res.registrations ?? [];
      setRegistrations(rows);
      setRooms(res.rooms ?? []);
      onCountChange?.(res.summary?.pendingCount ?? rows.length);

      setDraftsById((prev) => {
        const next: Record<number, CustomApprovalDraft> = {};
        const rMap = new Map((res.rooms ?? []).map((rm) => [rm.id, rm]));
        for (const r of rows) {
          if (prev[r.id]) {
            next[r.id] = prev[r.id];
          } else {
            const roomInfo = r.roomId ? rMap.get(r.roomId) : undefined;
            const joinYm = r.joiningMonth || currentYm;
            next[r.id] = {
              name: r.name,
              phone: r.phone,
              email: r.email || '',
              collegeOrWorkplace: r.collegeOrWorkplace || '',
              roomId: r.roomId || 0,
              bedId: roomInfo?.availableBeds[0]?.id,
              isCustomBilling: false,
              billing: {
                joiningMonth: joinYm,
                joinDate: joinYm === currentYm ? todayStr : `${joinYm}-01`,
                monthlyRent: roomInfo?.rentPerBed ?? r.defaultMonthlyRent ?? 6000,
                securityDeposit: 0,
                currentMonthStatus: 'START_NEXT_MONTH',
                currentMonthPartialDue: 0,
                hasPastDues: false,
                pastDues: [],
              },
            };
          }
        }
        return next;
      });
      setSelectedIds((prev) => prev.filter((id) => rows.some((r) => r.id === id)));
    } catch (err: any) {
      showToast(err?.message || 'Could not load pending registrations', 'error');
    } finally {
      setLoading(false);
    }
  }, [propertyId, currentYm, todayStr, onCountChange, showToast]);

  useEffect(() => {
    void loadRegistrations();
  }, [loadRegistrations]);

  const roomMap = useMemo(() => new Map(rooms.map((r) => [r.id, r])), [rooms]);

  // Group pending registrations by draft roomId so owner immediately sees over-capacity rooms
  const groupedByRoom = useMemo(() => {
    const groups = new Map<
      number,
      { room: RoomCapacityInfo | null; items: PendingRegistrationRow[] }
    >();
    for (const r of registrations) {
      const effectiveRoomId = draftsById[r.id]?.roomId ?? r.roomId ?? 0;
      const room = roomMap.get(effectiveRoomId) ?? null;
      const existing = groups.get(effectiveRoomId) ?? { room, items: [] };
      existing.items.push(r);
      groups.set(effectiveRoomId, existing);
    }
    return Array.from(groups.entries()).sort((a, b) => {
      const rA = a[1].room;
      const rB = b[1].room;
      if (!rA) return 1;
      if (!rB) return -1;
      return (
        rA.floorNumber - rB.floorNumber ||
        rA.roomNumber.localeCompare(rB.roomNumber, undefined, { numeric: true })
      );
    });
  }, [registrations, draftsById, roomMap]);

  const overCapacitySelectedRooms = useMemo(() => {
    const selectedByRoom = new Map<number, number>();
    for (const id of selectedIds) {
      const rId = draftsById[id]?.roomId ?? registrations.find((r) => r.id === id)?.roomId ?? 0;
      if (rId) {
        selectedByRoom.set(rId, (selectedByRoom.get(rId) ?? 0) + 1);
      }
    }
    const issues: string[] = [];
    for (const [rId, count] of selectedByRoom.entries()) {
      const room = roomMap.get(rId);
      if (room && count > room.vacantBedsCount) {
        issues.push(
          `Room ${room.roomNumber}: ${count} selected, only ${room.vacantBedsCount} vacant bed(s)`
        );
      }
    }
    return issues;
  }, [selectedIds, draftsById, registrations, roomMap]);

  const buildApprovePayload = (reg: PendingRegistrationRow, draft: CustomApprovalDraft) => {
    const isCustom = draft.isCustomBilling;
    const effectiveStatus: CurrentMonthBillingStatus = isCustom
      ? draft.billing.currentMonthStatus
      : defaultCurrentMonthStatus;
    const effectiveJoiningMonth = isCustom
      ? draft.billing.joiningMonth
      : reg.joiningMonth || defaultJoiningMonth;
    const pastDues = isCustom && draft.billing.hasPastDues ? draft.billing.pastDues : [];

    return {
      name: draft.name.trim(),
      phone: draft.phone.replace(/\D/g, '').slice(-10),
      email: draft.email.trim() || null,
      collegeOrWorkplace: draft.collegeOrWorkplace.trim(),
      roomId: draft.roomId,
      bedId: draft.bedId,
      monthlyRent: Math.max(1000, Math.round(draft.billing.monthlyRent || 6000)),
      securityDeposit: draft.billing.securityDeposit ?? 0,
      joiningMonth: effectiveJoiningMonth,
      currentMonthBilling: {
        status: effectiveStatus,
        ...(effectiveStatus === 'PARTIAL'
          ? { dueAmount: Math.max(1, draft.billing.currentMonthPartialDue) }
          : {}),
      },
      pastDues: pastDues.map((p: PastDueDraftItem) => ({
        periodMonth: p.periodMonth,
        dueAmount: Math.max(1, Math.round(p.dueAmount)),
        note: p.note,
      })),
    };
  };

  const handleQuickApprove = async (reg: PendingRegistrationRow) => {
    const draft = draftsById[reg.id];
    if (!draft || busyId !== null) return;
    setBusyId(reg.id);
    try {
      await apiFetch(`/api/registrations/${reg.id}/approve`, {
        method: 'POST',
        body: JSON.stringify(buildApprovePayload(reg, draft)),
      });
      showToast(`${formatTitleCase(draft.name)} approved & portal login activated!`);
      await loadRegistrations();
      await onApprovedAny();
    } catch (err: any) {
      showToast(err?.message || 'Could not approve resident', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleBulkApprove = async () => {
    if (selectedIds.length === 0 || bulkBusy) return;
    if (overCapacitySelectedRooms.length > 0) {
      showToast(overCapacitySelectedRooms[0], 'error');
      return;
    }

    const firstReg = registrations.find((r) => r.id === selectedIds[0]);
    const targetPropId = propertyId || firstReg?.propertyId;
    if (!targetPropId) return;

    const mixedProperties = selectedIds.some(
      (id) => registrations.find((r) => r.id === id)?.propertyId !== targetPropId
    );
    if (mixedProperties) {
      showToast('Select residents from one hostel at a time for bulk approval.', 'error');
      return;
    }

    setBulkBusy(true);
    try {
      const items = selectedIds
        .map((id) => {
          const reg = registrations.find((r) => r.id === id);
          const draft = draftsById[id];
          if (!reg || !draft) return null;
          return {
            registrationId: id,
            ...buildApprovePayload(reg, draft),
          };
        })
        .filter(Boolean);

      const res = await apiFetch<{
        approvedCount: number;
        failedCount: number;
        failures: Array<{ registrationId: number; name: string; reason: string }>;
      }>('/api/registrations/bulk-approve', {
        method: 'POST',
        body: JSON.stringify({
          propertyId: targetPropId,
          defaultJoiningMonth,
          defaultCurrentMonthStatus,
          items,
        }),
      });

      if (res.approvedCount > 0) {
        showToast(
          `Approved ${res.approvedCount} resident${res.approvedCount === 1 ? '' : 's'} & activated their portal logins!`
        );
      }
      if (res.failedCount > 0 && res.failures[0]) {
        showToast(
          `${res.failedCount} could not be approved: ${res.failures[0].name} — ${res.failures[0].reason}`,
          'error'
        );
      }
      await loadRegistrations();
      if (res.approvedCount > 0) {
        await onApprovedAny();
      }
    } catch (err: any) {
      showToast(err?.message || 'Bulk approval failed', 'error');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget || busyId !== null) return;
    setBusyId(rejectTarget.id);
    try {
      await apiFetch(`/api/registrations/${rejectTarget.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason.trim() }),
      });
      showToast(`Declined ${formatTitleCase(rejectTarget.name)}.`);
      setRejectTarget(null);
      setRejectReason('');
      await loadRegistrations();
    } catch (err: any) {
      showToast(err?.message || 'Could not decline registration', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const openEditDrawer = (reg: PendingRegistrationRow) => {
    const existing = draftsById[reg.id];
    if (!existing) return;
    setEditingReg(reg);
    setEditDraft({
      ...existing,
      billing: { ...existing.billing, pastDues: [...existing.billing.pastDues] },
    });
  };

  if (loading) {
    return (
      <div className="pg-card-static p-6 text-center text-xs text-slate-500">
        Loading pending resident registrations...
      </div>
    );
  }

  if (registrations.length === 0) {
    return (
      <div className="pg-card-static space-y-3 p-6 text-center">
        <Users className="mx-auto h-8 w-8 text-emerald-600 dark:text-emerald-400" />
        <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
          No Pending Registrations
        </h3>
        <p className="mx-auto max-w-md text-xs text-slate-500 dark:text-slate-400">
          Share your hostel self-registration link and 4-digit join code in your WhatsApp group so students can submit their own details.
        </p>
        <button
          type="button"
          onClick={onOpenSelfRegSettings}
          className="pg-btn-primary inline-flex min-h-10 items-center gap-1.5 px-4 py-2 text-xs"
        >
          <KeyRound className="h-3.5 w-3.5" />
          <span>Get Self-Registration Link &amp; QR</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Batch Controls & Bulk Approve Bar */}
      <div className="pg-card-static space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">
              Pending Student Approvals ({registrations.length})
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Review rooms, edit details or past dues, then approve silently (portal accounts activate immediately).
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadRegistrations()}
            className="pg-btn-secondary min-h-9 px-3 text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-3 dark:border-slate-800 dark:bg-slate-950/60">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
              Batch Default Joining Month
            </label>
            <input
              type="month"
              max={currentYm}
              value={defaultJoiningMonth}
              onChange={(e) => setDefaultJoiningMonth(e.target.value || currentYm)}
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
              Batch Current Month Status
            </label>
            <Select
              value={defaultCurrentMonthStatus}
              onChange={(e) =>
                setDefaultCurrentMonthStatus(
                  e.target.value as 'START_NEXT_MONTH' | 'PAID' | 'UNPAID'
                )
              }
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="START_NEXT_MONTH">Start billing next month (₹0 now)</option>
              <option value="PAID">Current month Paid (₹0 now)</option>
              <option value="UNPAID">Current month Unpaid (Create bill)</option>
            </Select>
          </div>
          <div className="flex items-end gap-2">
            <button
              type="button"
              onClick={() =>
                setSelectedIds((prev) =>
                  prev.length === registrations.length ? [] : registrations.map((r) => r.id)
                )
              }
              className="pg-btn-secondary h-9 px-3 text-xs"
            >
              {selectedIds.length === registrations.length ? 'Clear All' : 'Select All'}
            </button>
            <button
              type="button"
              disabled={selectedIds.length === 0 || bulkBusy || overCapacitySelectedRooms.length > 0}
              onClick={() => void handleBulkApprove()}
              className="pg-btn-primary h-9 flex-1 justify-center px-3 text-xs disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>
                {bulkBusy ? 'Approving...' : `Approve (${selectedIds.length})`}
              </span>
            </button>
          </div>
        </div>

        {overCapacitySelectedRooms.length > 0 && (
          <div className="flex items-start gap-2 rounded-xl border border-rose-400/50 bg-rose-500/10 p-3 text-xs font-medium text-rose-800 dark:text-rose-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">Room capacity exceeded in selection:</p>
              <p className="mt-0.5">{overCapacitySelectedRooms.join(' · ')}</p>
            </div>
          </div>
        )}
      </div>

      {/* Room-Grouped Registrations */}
      <div className="space-y-4">
        {groupedByRoom.map(([roomIdKey, group]) => {
          const rm = group.room;
          const totalOccPlusGroup = rm ? rm.occupiedBeds + group.items.length : 0;
          const isOverCap = rm ? totalOccPlusGroup > rm.totalBeds : true;
          const availableRoomsSameProp = rm
            ? rooms.filter((r) => r.propertyId === rm.propertyId)
            : rooms;

          return (
            <div
              key={`reg-room-${roomIdKey}`}
              className={`pg-card-static overflow-hidden ${
                isOverCap ? 'border-amber-400/70 dark:border-amber-600/60' : ''
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-3 dark:border-white/10 dark:bg-slate-950/50">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                    {rm ? `Room ${rm.roomNumber}` : 'Unassigned Room'}
                  </span>
                  {rm && (
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {rm.propertyName} · Floor {rm.floorNumber} · {rm.isAc ? 'AC' : 'Non-AC'} ·{' '}
                      {formatINR(rm.rentPerBed)}/mo
                    </span>
                  )}
                </div>
                {rm && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-bold ${
                      isOverCap
                        ? 'bg-amber-500/20 text-amber-900 dark:text-amber-200'
                        : 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                    }`}
                  >
                    {isOverCap ? '⚠️ ' : '✓ '}
                    {totalOccPlusGroup}/{rm.totalBeds} beds ({rm.vacantBedsCount} vacant)
                  </span>
                )}
              </div>

              <div className="divide-y divide-slate-100 dark:divide-white/5">
                {group.items.map((reg) => {
                  const draft = draftsById[reg.id];
                  if (!draft) return null;
                  const isChecked = selectedIds.includes(reg.id);
                  const roomForRow = roomMap.get(draft.roomId) ?? rm;
                  const rowRooms = rooms.filter((r) => r.propertyId === reg.propertyId);

                  return (
                    <div
                      key={reg.id}
                      className="flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between"
                    >
                      <div className="flex min-w-0 items-start gap-3">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          aria-label={`Select ${reg.name}`}
                          onChange={(e) =>
                            setSelectedIds((prev) =>
                              e.target.checked
                                ? [...prev, reg.id]
                                : prev.filter((id) => id !== reg.id)
                            )
                          }
                          className="mt-1 h-4 w-4 rounded border-slate-300 text-emerald-600"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-semibold text-slate-900 dark:text-white">
                              {formatTitleCase(draft.name)}
                            </p>
                            <span className="font-mono text-xs text-slate-600 dark:text-slate-300">
                              {draft.phone}
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                              <ShieldCheck className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                              {reg.loginType === 'GOOGLE' ? 'Google Login' : 'Phone + Password'}
                            </span>
                            {draft.isCustomBilling && (
                              <span className="rounded-full bg-orange-500/15 px-2 py-0.5 text-[10px] font-semibold text-orange-800 dark:text-orange-300">
                                Custom Dues Set
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {draft.collegeOrWorkplace || 'Resident'}
                            {draft.email ? ` · ${draft.email}` : ''} · Submitted{' '}
                            {formatDateIN(reg.createdAt)}
                          </p>
                        </div>
                      </div>

                      {/* Quick Inline Room, Rent & Action Controls */}
                      <div className="flex flex-wrap items-center gap-2">
                        <Select
                          aria-label={`Assign room for ${draft.name}`}
                          value={String(draft.roomId || '')}
                          onChange={(e) => {
                            const nextRoomId = Number(e.target.value);
                            const nextRoom = roomMap.get(nextRoomId);
                            setDraftsById((prev) => ({
                              ...prev,
                              [reg.id]: {
                                ...prev[reg.id],
                                roomId: nextRoomId,
                                bedId: nextRoom?.availableBeds[0]?.id,
                                billing: {
                                  ...prev[reg.id].billing,
                                  monthlyRent: nextRoom?.rentPerBed ?? prev[reg.id].billing.monthlyRent,
                                },
                              },
                            }));
                          }}
                          className="h-10 rounded-xl border border-slate-200 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                        >
                          {(rowRooms.length > 0 ? rowRooms : availableRoomsSameProp).map((r) => (
                            <option key={r.id} value={r.id}>
                              Room {r.roomNumber} ({r.vacantBedsCount} free)
                            </option>
                          ))}
                        </Select>

                        <div className="flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 dark:border-slate-700 dark:bg-slate-950">
                          <span className="text-xs text-slate-400">₹</span>
                          <input
                            type="number"
                            inputMode="numeric"
                            aria-label={`Monthly rent for ${draft.name}`}
                            min={1000}
                            value={draft.billing.monthlyRent || ''}
                            onChange={(e) => {
                              const nextRent = Number(e.target.value) || 0;
                              setDraftsById((prev) => ({
                                ...prev,
                                [reg.id]: {
                                  ...prev[reg.id],
                                  billing: {
                                    ...prev[reg.id].billing,
                                    monthlyRent: nextRent,
                                  },
                                },
                              }));
                            }}
                            className="h-10 w-20 bg-transparent font-mono text-xs font-semibold text-slate-900 focus:outline-none dark:text-white"
                          />
                        </div>

                        <button
                          type="button"
                          onClick={() => openEditDrawer(reg)}
                          className="pg-btn-secondary min-h-10 px-3 py-1.5 text-xs"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          <span>Edit &amp; Dues</span>
                        </button>

                        <button
                          type="button"
                          disabled={
                            busyId === reg.id ||
                            !roomForRow ||
                            roomForRow.vacantBedsCount === 0
                          }
                          onClick={() => void handleQuickApprove(reg)}
                          className="pg-btn-primary min-h-10 px-3 py-1.5 text-xs disabled:opacity-50"
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>{busyId === reg.id ? 'Saving...' : 'Approve'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={busyId === reg.id}
                          onClick={() => {
                            setRejectTarget(reg);
                            setRejectReason('');
                          }}
                          aria-label={`Decline ${reg.name}`}
                          className="inline-flex min-h-10 items-center gap-1 rounded-xl border border-rose-200 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-300 dark:hover:bg-rose-950/40"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          <span className="sr-only sm:not-sr-only">Decline</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Edit & Set Month-Wise Dues Drawer */}
      {editingReg && editDraft && (
        <AccessibleModal
          open
          busy={busyId === editingReg.id}
          onClose={() => {
            setEditingReg(null);
            setEditDraft(null);
          }}
          ariaLabel={`Review & Set Dues for ${editDraft.name}`}
          className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/70 p-0 backdrop-blur-md sm:items-center sm:p-4"
        >
          <div className="pg-modal-panel flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl dark:border-slate-800 dark:bg-[#0B1220]">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/10">
              <div className="min-w-0">
                <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                  Edit Details &amp; Set Dues
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  {editingReg.propertyName} · {editingReg.loginType === 'GOOGLE' ? 'Google Login' : 'Phone + Password'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingReg(null);
                  setEditDraft(null);
                }}
                aria-label="Close review drawer"
                className="flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium">Full Name *</label>
                  <input
                    required
                    value={editDraft.name}
                    onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })}
                    className="pg-input mt-1 h-10 w-full text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">Mobile (10 digits) *</label>
                  <input
                    required
                    value={editDraft.phone}
                    onChange={(e) => setEditDraft({ ...editDraft, phone: e.target.value })}
                    className="pg-input mt-1 h-10 w-full font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">College / Workplace</label>
                  <input
                    value={editDraft.collegeOrWorkplace}
                    onChange={(e) =>
                      setEditDraft({ ...editDraft, collegeOrWorkplace: e.target.value })
                    }
                    className="pg-input mt-1 h-10 w-full text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">Email (Optional)</label>
                  <input
                    type="email"
                    value={editDraft.email}
                    onChange={(e) => setEditDraft({ ...editDraft, email: e.target.value })}
                    className="pg-input mt-1 h-10 w-full text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium">Room *</label>
                  <Select
                    value={String(editDraft.roomId || '')}
                    onChange={(e) => {
                      const nextRoomId = Number(e.target.value);
                      const rm = roomMap.get(nextRoomId);
                      const firstBed = rm?.availableBeds[0];
                      setEditDraft({
                        ...editDraft,
                        roomId: nextRoomId,
                        bedId: firstBed?.id,
                        billing: {
                          ...editDraft.billing,
                          monthlyRent: firstBed?.effectiveRent ?? rm?.rentPerBed ?? editDraft.billing.monthlyRent,
                        },
                      });
                    }}
                    className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    {rooms
                      .filter((r) => r.propertyId === editingReg.propertyId)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          Room {r.roomNumber} ({r.vacantBedsCount} vacant · {formatINR(r.rentPerBed)})
                        </option>
                      ))}
                  </Select>
                </div>
                <div>
                  <label className="block text-xs font-medium">Assign Bed *</label>
                  <Select
                    value={String(editDraft.bedId || '')}
                    onChange={(e) => {
                      const nextBedId = Number(e.target.value);
                      const rm = roomMap.get(editDraft.roomId);
                      const chosenBed = rm?.availableBeds.find((b) => b.id === nextBedId);
                      setEditDraft({
                        ...editDraft,
                        bedId: nextBedId,
                        billing: {
                          ...editDraft.billing,
                          monthlyRent: chosenBed?.effectiveRent ?? editDraft.billing.monthlyRent,
                        },
                      });
                    }}
                    className="mt-1 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    {(roomMap.get(editDraft.roomId)?.availableBeds ?? []).length === 0 ? (
                      <option value="">No vacant beds in this room</option>
                    ) : (
                      (roomMap.get(editDraft.roomId)?.availableBeds ?? []).map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.bedLabel} ({formatINR(b.effectiveRent)}/mo)
                        </option>
                      ))
                    )}
                  </Select>
                </div>
              </div>

              <ResidentBillingSetupFields
                value={editDraft.billing}
                onChange={(updater) =>
                  setEditDraft((prev) =>
                    prev
                      ? {
                          ...prev,
                          isCustomBilling: true,
                          billing: updater(prev.billing),
                        }
                      : null
                  )
                }
                joiningMonthInputId="reg-approve-joining-month"
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-white/10">
              <button
                type="button"
                onClick={() => {
                  setDraftsById((prev) => ({
                    ...prev,
                    [editingReg.id]: { ...editDraft, isCustomBilling: true },
                  }));
                  setEditingReg(null);
                  setEditDraft(null);
                  showToast('Saved custom rent & dues for bulk approval.');
                }}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                Save Edits
              </button>
              <button
                type="button"
                disabled={busyId === editingReg.id || !editDraft.bedId}
                onClick={async () => {
                  setBusyId(editingReg.id);
                  try {
                    await apiFetch(`/api/registrations/${editingReg.id}/approve`, {
                      method: 'POST',
                      body: JSON.stringify(buildApprovePayload(editingReg, { ...editDraft, isCustomBilling: true })),
                    });
                    showToast(`${formatTitleCase(editDraft.name)} approved & activated!`);
                    setEditingReg(null);
                    setEditDraft(null);
                    await loadRegistrations();
                    await onApprovedAny();
                  } catch (err: any) {
                    showToast(err?.message || 'Approval failed', 'error');
                  } finally {
                    setBusyId(null);
                  }
                }}
                className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-50"
              >
                {busyId === editingReg.id ? 'Approving...' : 'Approve & Activate Student'}
              </button>
            </div>
          </div>
        </AccessibleModal>
      )}

      {/* Reject Modal */}
      {rejectTarget && (
        <AccessibleModal
          open
          busy={busyId === rejectTarget.id}
          onClose={() => setRejectTarget(null)}
          ariaLabel="Decline Registration"
        >
          <form
            onSubmit={handleReject}
            className="pg-modal-panel w-full max-w-md space-y-4 rounded-t-2xl border border-slate-200 bg-white p-5 shadow-xl sm:rounded-2xl dark:border-white/10 dark:bg-[#0B1220]"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                Decline Registration
              </h3>
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                aria-label="Close modal"
                className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {formatTitleCase(rejectTarget.name)} ({rejectTarget.phone}) will see your reason if they check or retry the join link.
            </p>
            <div>
              <label htmlFor="reg-reject-reason" className="block text-xs font-medium">
                Reason shown to student (Optional)
              </label>
              <input
                id="reg-reject-reason"
                maxLength={240}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="e.g. Wrong room selected, please resubmit for Room 204"
                className="pg-input mt-1 h-10 w-full text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyId === rejectTarget.id}
                className="min-h-10 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
              >
                {busyId === rejectTarget.id ? 'Declining...' : 'Confirm Decline'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}
    </div>
  );
}
