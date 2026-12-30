import React, { useMemo, useState } from 'react';
import { History, Plus, Trash2, X } from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import { DuplicateConflictBanner } from '../ui/DuplicateConflictBanner';
import { Select } from '../ui/Select';
import { apiFetch } from '../../lib/api';
import { type DuplicateConflictInfo, parseDuplicateConflict, useSubmissionLock } from '../../lib/duplicateProtection';

export interface HistoricalPropertyOption {
  id: number;
  name: string;
  city?: string;
  recordStatus?: string;
}

export interface HistoricalStayPaymentDraft {
  amount: string;
  paidAt: string;
  method: 'UNKNOWN' | 'CASH' | 'UPI' | 'BANK' | 'ONLINE';
  reference: string;
}

export interface EditableHistoricalStay {
  id: number;
  propertyId: number;
  name: string;
  phone: string | null;
  email: string | null;
  joinDate: string;
  leaveDate: string | null;
  monthlyRent: number | null;
  historicalRoomNumber?: string | null;
  historicalBedLabel?: string | null;
  notes?: string | null;
  historicalPaymentNotes?: string | null;
}

export function AddHistoricalStayModal({
  properties,
  defaultPropertyId,
  existingStay,
  onClose,
  onSaved,
}: {
  properties: HistoricalPropertyOption[];
  defaultPropertyId?: number;
  existingStay?: EditableHistoricalStay | null;
  onClose: () => void;
  onSaved: (message: string) => Promise<void> | void;
}) {
  const isEdit = Boolean(existingStay);
  const todayStr = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

  const initialPropertyId = useMemo(() => {
    if (existingStay) return existingStay.propertyId;
    if (defaultPropertyId && properties.some((p) => p.id === defaultPropertyId)) return defaultPropertyId;
    return properties[0]?.id ?? 0;
  }, [existingStay, defaultPropertyId, properties]);

  const [propertyId, setPropertyId] = useState<number>(initialPropertyId);
  const [name, setName] = useState(existingStay?.name ?? '');
  const [phone, setPhone] = useState(existingStay?.phone ?? '');
  const [email, setEmail] = useState(existingStay?.email ?? '');
  const [joinDate, setJoinDate] = useState(existingStay?.joinDate ?? todayStr);
  const [leaveDate, setLeaveDate] = useState(existingStay?.leaveDate ?? todayStr);
  const [monthlyRent, setMonthlyRent] = useState(
    existingStay?.monthlyRent !== null && existingStay?.monthlyRent !== undefined ? String(existingStay.monthlyRent) : ''
  );
  const [historicalRoomNumber, setHistoricalRoomNumber] = useState(existingStay?.historicalRoomNumber ?? '');
  const [historicalBedLabel, setHistoricalBedLabel] = useState(existingStay?.historicalBedLabel ?? '');
  const [notes, setNotes] = useState(existingStay?.notes ?? '');
  const [historicalPaymentNotes, setHistoricalPaymentNotes] = useState(existingStay?.historicalPaymentNotes ?? '');
  const [historicalPayments, setHistoricalPayments] = useState<HistoricalStayPaymentDraft[]>([]);
  const stayLock = useSubmissionLock('hist-stay');
  const busy = stayLock.submitting;
  const [conflictInfo, setConflictInfo] = useState<DuplicateConflictInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activeProperties = properties.filter((p) => (p.recordStatus ?? 'ACTIVE') === 'ACTIVE');
  const archivedProperties = properties.filter((p) => (p.recordStatus ?? 'ACTIVE') === 'ARCHIVED');

  function addPaymentRow() {
    setHistoricalPayments((prev) => [
      ...prev,
      { amount: '', paidAt: leaveDate || todayStr, method: 'UNKNOWN', reference: '' },
    ]);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!isEdit && !propertyId) {
      setError('Select a hostel or add an archived hostel first.');
      return;
    }
    if (leaveDate < joinDate) {
      setError('Move-out date cannot be before join date.');
      return;
    }

    const parsedRent = monthlyRent.trim() === '' ? null : Number(monthlyRent);
    if (parsedRent !== null && (!Number.isFinite(parsedRent) || parsedRent < 0)) {
      setError('Monthly rent must be 0 or higher, or left blank.');
      return;
    }

    const cleanPayments = historicalPayments
      .filter((row) => row.amount.trim() !== '')
      .map((row) => ({
        amount: Math.round(Number(row.amount)),
        paidAt: row.paidAt || leaveDate,
        method: row.method,
        reference: row.reference.trim(),
      }));
    if (cleanPayments.some((p) => !Number.isFinite(p.amount) || p.amount < 1)) {
      setError('Entered historical payment amounts must be at least ₹1.');
      return;
    }

    await stayLock.runLocked(async (idempotencyKey) => {
      setError(null);
      setConflictInfo(null);
      try {
        if (isEdit && existingStay) {
          await apiFetch(`/api/tenants/historical/${existingStay.id}`, {
            method: 'PATCH',
            body: JSON.stringify({
              name: name.trim(),
              phone: phone.trim(),
              email: email.trim(),
              joinDate,
              leaveDate,
              monthlyRent: parsedRent,
              historicalRoomNumber: historicalRoomNumber.trim(),
              historicalBedLabel: historicalBedLabel.trim(),
              notes: notes.trim(),
              historicalPaymentNotes: historicalPaymentNotes.trim(),
            }),
          });
          await onSaved(`Updated historical stay record for ${name.trim()}.`);
        } else {
          await apiFetch('/api/tenants/historical', {
            method: 'POST',
            body: JSON.stringify({
              propertyId,
              name: name.trim(),
              phone: phone.trim(),
              email: email.trim(),
              joinDate,
              leaveDate,
              monthlyRent: parsedRent,
              historicalRoomNumber: historicalRoomNumber.trim(),
              historicalBedLabel: historicalBedLabel.trim(),
              notes: notes.trim(),
              historicalPaymentNotes: historicalPaymentNotes.trim(),
              historicalPayments: cleanPayments,
              idempotencyKey,
            }),
          });
          await onSaved(`Saved previous stay record for ${name.trim()} in Historical Logbook.`);
        }
        onClose();
      } catch (err: any) {
        const parsed = parseDuplicateConflict(err);
        if (parsed) {
          setConflictInfo(parsed);
          setError(null);
        } else {
          setError(err?.message || 'Could not save previous stay record.');
        }
      }
    });
  }

  return (
    <AccessibleModal
      open
      busy={busy}
      onClose={onClose}
      ariaLabel={isEdit ? 'Edit Previous Stay' : 'Add Previous Stay'}
    >
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl dark:border-slate-800 dark:bg-[#0B132B]">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <History className="h-5 w-5 text-emerald-700 dark:text-emerald-400" />
            <div>
              <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                {isEdit ? 'Edit Previous Stay' : 'Add Previous Stay (Historical Logbook)'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Record past residents for reference without affecting live beds or billing.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
            Historical stays stay marked as <strong>Previous Stay / Moved Out</strong>. They never occupy active beds,
            count in subscription pricing, generate monthly invoices, or send WhatsApp/email alerts.
          </div>

          {!isEdit && (
            <div>
              <label htmlFor="hist-hostel" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Hostel (Active or Closed / Archived) *
              </label>
              <Select
                id="hist-hostel"
                required
                value={String(propertyId)}
                onChange={(e) => setPropertyId(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                {properties.length === 0 && <option value="0">No hostels available</option>}
                {activeProperties.length > 0 && (
                  <optgroup label="Active Hostels">
                    {activeProperties.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {p.city ? ` (${p.city})` : ''}
                      </option>
                    ))}
                  </optgroup>
                )}
                {archivedProperties.length > 0 && (
                  <optgroup label="Old / Closed Hostels (Archived)">
                    {archivedProperties.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {p.city ? ` (${p.city})` : ''} · Archived
                      </option>
                    ))}
                  </optgroup>
                )}
              </Select>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label htmlFor="hist-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Resident Full Name *
              </label>
              <input
                id="hist-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Karthik Reddy"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="hist-phone" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Mobile Number (optional)
              </label>
              <input
                id="hist-phone"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="9876543210"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="hist-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Email (optional)
              </label>
              <input
                id="hist-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="resident@example.com"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="hist-join" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Stay From (Join Date) *
              </label>
              <input
                id="hist-join"
                type="date"
                required
                value={joinDate}
                onChange={(e) => setJoinDate(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="hist-leave" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Stay Until (Move-Out Date) *
              </label>
              <input
                id="hist-leave"
                type="date"
                required
                value={leaveDate}
                onChange={(e) => setLeaveDate(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="hist-room" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Room No. (optional label)
              </label>
              <input
                id="hist-room"
                value={historicalRoomNumber}
                onChange={(e) => setHistoricalRoomNumber(e.target.value)}
                placeholder="e.g., 204 (does not lock live bed)"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="hist-bed" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Bed Label (optional)
              </label>
              <input
                id="hist-bed"
                value={historicalBedLabel}
                onChange={(e) => setHistoricalBedLabel(e.target.value)}
                placeholder="e.g., Bed B"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="hist-rent" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Monthly Rent (₹, optional)
              </label>
              <input
                id="hist-rent"
                type="number"
                min={0}
                value={monthlyRent}
                onChange={(e) => setMonthlyRent(e.target.value)}
                placeholder="Leave blank if unknown"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="hist-pay-notes" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Historical Payment Notes (optional)
              </label>
              <textarea
                id="hist-pay-notes"
                rows={2}
                value={historicalPaymentNotes}
                onChange={(e) => setHistoricalPaymentNotes(e.target.value)}
                placeholder="e.g., Settled ₹18,000 total via cash across 3 months; deposit refunded on move-out."
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="hist-notes" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Stay Notes (optional)
              </label>
              <textarea
                id="hist-notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Any extra logbook remarks (college, ID check note, exit reason)"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          </div>

          {!isEdit && (
            <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Imported Historical Payments (optional)
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Tagged as Imported History so they stay distinct from live monthly rent payments.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={addPaymentRow}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Payment
                </button>
              </div>
              {historicalPayments.length > 0 && (
                <div className="mt-3 space-y-2">
                  {historicalPayments.map((row, idx) => (
                    <div key={idx} className="grid grid-cols-1 gap-2 rounded-lg bg-slate-50 p-2.5 sm:grid-cols-4 dark:bg-slate-950">
                      <input
                        type="number"
                        min={1}
                        aria-label="Historical payment amount"
                        placeholder="Amount ₹"
                        value={row.amount}
                        onChange={(e) =>
                          setHistoricalPayments((curr) =>
                            curr.map((item, i) => (i === idx ? { ...item, amount: e.target.value } : item))
                          )
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                      />
                      <input
                        type="date"
                        aria-label="Historical payment date"
                        value={row.paidAt}
                        onChange={(e) =>
                          setHistoricalPayments((curr) =>
                            curr.map((item, i) => (i === idx ? { ...item, paidAt: e.target.value } : item))
                          )
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                      />
                      <Select
                        aria-label="Historical payment method"
                        value={row.method}
                        onChange={(e) =>
                          setHistoricalPayments((curr) =>
                            curr.map((item, i) =>
                              i === idx ? { ...item, method: e.target.value as HistoricalStayPaymentDraft['method'] } : item
                            )
                          )
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                      >
                        <option value="UNKNOWN">Not recorded</option>
                        <option value="CASH">Cash</option>
                        <option value="UPI">UPI</option>
                        <option value="BANK">Bank</option>
                        <option value="ONLINE">Online</option>
                      </Select>
                      <div className="flex gap-1.5">
                        <input
                          aria-label="Historical payment reference"
                          placeholder="Ref (optional)"
                          value={row.reference}
                          onChange={(e) =>
                            setHistoricalPayments((curr) =>
                              curr.map((item, i) => (i === idx ? { ...item, reference: e.target.value } : item))
                            )
                          }
                          className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                        <button
                          type="button"
                          aria-label="Remove payment row"
                          onClick={() => setHistoricalPayments((curr) => curr.filter((_, i) => i !== idx))}
                          className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {conflictInfo && (
            <DuplicateConflictBanner
              conflict={conflictInfo}
              onViewExisting={onClose}
              onCancel={onClose}
            />
          )}
          {error && <p className="text-xs font-medium text-red-600 dark:text-red-400">{error}</p>}

          <div className="flex justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || (!isEdit && properties.length === 0)}
              className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
            >
              {busy ? 'Saving...' : isEdit ? 'Save Changes' : 'Save Previous Stay'}
            </button>
          </div>
        </form>
      </div>
    </AccessibleModal>
  );
}
