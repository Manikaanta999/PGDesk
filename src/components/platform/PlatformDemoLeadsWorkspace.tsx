import { useEffect, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Copy, Search } from 'lucide-react';
import { Select } from '../ui/Select';
import { AccessibleModal } from '../ui/AccessibleModal';
import { formatDateDDMMYYYY, formatDateTimeIST } from '../../lib/format';
import { apiFetch } from '../../lib/api';
import { useToast } from '../../context/ToastContext';

type Lead = {
  id: number;
  hostelName: string;
  contactName: string;
  email: string;
  phone: string;
  city: string;
  estimatedBedCount: number;
  contactPreference: string;
  status: string;
  followUpStatus: string;
  followUpAt: string | null;
  internalNotes: string;
  source: string;
  requestedAccountTier?: 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE';
  convertedOrganizationId: number | null;
  convertedAt: string | null;
  createdAt: string;
};

type EventRow = {
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  createdAt: string;
};

const statuses = ['NEW', 'CONTACTED', 'DEMO_SCHEDULED', 'CONVERTED', 'REJECTED', 'LOST'];

const toLocalInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const inputClass =
  'mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

export function PlatformDemoLeadsWorkspace() {
  const { showToast } = useToast();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [assignedNote, setAssignedNote] = useState('');
  const [followUpStatus, setFollowUpStatus] = useState('PENDING');
  const [followUpAt, setFollowUpAt] = useState('');
  const [leadStatus, setLeadStatus] = useState('NEW');
  const [invitationLink, setInvitationLink] = useState<string | null>(null);
  const [deliveryWarning, setDeliveryWarning] = useState<string | null>(null);
  const [retryEmail, setRetryEmail] = useState('');

  const [convertModalOpen, setConvertModalOpen] = useState(false);
  const [convertEmailInput, setConvertEmailInput] = useState('');
  const [convertAccountTier, setConvertAccountTier] = useState<'LISTING_ONLY' | 'LISTING_AND_SOFTWARE'>('LISTING_AND_SOFTWARE');
  const [convertError, setConvertError] = useState<string | null>(null);

  const selected = leads.find((lead) => lead.id === selectedId) ?? null;

  const refresh = async () => {
    setLoading(true);
    try {
      const query = new URLSearchParams({ page: String(page), limit: '25', search });
      if (status) query.set('status', status);
      const result = await apiFetch<{ leads: Lead[]; total: number }>(
        `/api/platform/demo-leads?${query}`
      );
      setLeads(result.leads);
      setTotal(result.total);
      setError(null);
      if (selectedId !== null) {
        const latest = result.leads.find((x) => x.id === selectedId);
        if (latest) {
          setNotes(latest.internalNotes);
          setLeadStatus(latest.status);
          setFollowUpStatus(latest.followUpStatus);
          setFollowUpAt(toLocalInput(latest.followUpAt));
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo leads are unavailable.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, [page, status, search]);

  useEffect(() => {
    if (selectedId === null) {
      setEvents([]);
      return;
    }
    let active = true;
    apiFetch<{ events: EventRow[] }>(`/api/platform/demo-leads/${selectedId}/events`)
      .then((v) => {
        if (active) setEvents(v.events);
      })
      .catch(() => {
        if (active) setEvents([]);
      });
    return () => {
      active = false;
    };
  }, [selectedId]);

  const choose = (lead: Lead) => {
    setSelectedId(lead.id);
    setInvitationLink(null);
    setDeliveryWarning(null);
    setRetryEmail(lead.email || '');
    setNotes(lead.internalNotes);
    setAssignedNote('');
    setLeadStatus(lead.status);
    setFollowUpStatus(lead.followUpStatus);
    setFollowUpAt(toLocalInput(lead.followUpAt));
  };

  const save = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      await apiFetch(`/api/platform/demo-leads/${selected.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: leadStatus,
          followUpStatus,
          followUpAt: followUpAt ? new Date(followUpAt).toISOString() : null,
          internalNotes: notes,
          ...(assignedNote.trim() ? { assignedNote: assignedNote.trim() } : {}),
        }),
      });
      showToast('Demo lead updated.');
      setAssignedNote('');
      await refresh();
      const e = await apiFetch<{ events: EventRow[] }>(
        `/api/platform/demo-leads/${selected.id}/events`
      );
      setEvents(e.events);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lead could not be updated.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const markDemoCompleted = async () => {
    if (!selected || selected.status === 'CONVERTED') return;
    setSaving(true);
    try {
      await apiFetch(`/api/platform/demo-leads/${selected.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ followUpStatus: 'COMPLETED', eventAction: 'DEMO_COMPLETED' }),
      });
      showToast('Demo marked completed.');
      await refresh();
      const e = await apiFetch<{ events: EventRow[] }>(
        `/api/platform/demo-leads/${selected.id}/events`
      );
      setEvents(e.events);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Could not mark demo completed.',
        'error'
      );
    } finally {
      setSaving(false);
    }
  };

  const openConvertModal = () => {
    if (!selected || selected.status === 'CONVERTED') return;
    setConvertEmailInput(selected.email.trim());
    setConvertAccountTier(
      selected.requestedAccountTier === 'LISTING_ONLY' ? 'LISTING_ONLY' : 'LISTING_AND_SOFTWARE'
    );
    setConvertError(null);
    setConvertModalOpen(true);
  };

  const confirmConvert = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selected || selected.status === 'CONVERTED') return;
    const targetEmail = convertEmailInput.trim();
    if (!targetEmail) {
      setConvertError('Owner email is required to send the activation link.');
      return;
    }

    setSaving(true);
    setConvertError(null);
    setInvitationLink(null);
    setDeliveryWarning(null);
    setRetryEmail(targetEmail);
    try {
      const result = await apiFetch<{ message: string; invitationUrl?: string }>(
        `/api/platform/demo-leads/${selected.id}/convert`,
        {
          method: 'POST',
          body: JSON.stringify({ email: targetEmail, accountTier: convertAccountTier }),
        }
      );
      showToast(result.message);
      setConvertModalOpen(false);
      setInvitationLink(result.invitationUrl ?? null);
      await refresh();
      const e = await apiFetch<{ events: EventRow[] }>(
        `/api/platform/demo-leads/${selected.id}/events`
      );
      setEvents(e.events);
    } catch (err) {
      const apiErr = err as {
        message?: string;
        data?: { leadConverted?: boolean; retryAllowed?: boolean };
      } | null;
      const msg = err instanceof Error ? err.message : 'Lead could not be converted.';
      showToast(msg, 'error');
      setConvertError(msg);
      if (apiErr?.data?.leadConverted || apiErr?.data?.retryAllowed) {
        setConvertModalOpen(false);
        setDeliveryWarning(msg);
        await refresh();
        const e = await apiFetch<{ events: EventRow[] }>(
          `/api/platform/demo-leads/${selected.id}/events`
        ).catch(() => null);
        if (e) setEvents(e.events);
      }
    } finally {
      setSaving(false);
    }
  };

  const retryInvitation = async () => {
    if (!selected || selected.status !== 'CONVERTED') return;
    const targetEmail = retryEmail.trim() || selected.email.trim();
    if (!targetEmail) {
      showToast('Enter a valid owner email before retrying.', 'error');
      return;
    }
    setSaving(true);
    setInvitationLink(null);
    try {
      const result = await apiFetch<{ message: string; invitationUrl?: string }>(
        `/api/platform/demo-leads/${selected.id}/retry-invitation`,
        {
          method: 'POST',
          body: JSON.stringify({ email: targetEmail }),
        }
      );
      setDeliveryWarning(null);
      setInvitationLink(result.invitationUrl ?? null);
      showToast(result.message);
      await refresh();
      const e = await apiFetch<{ events: EventRow[] }>(
        `/api/platform/demo-leads/${selected.id}/events`
      ).catch(() => null);
      if (e) setEvents(e.events);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Owner invitation retry failed.';
      setDeliveryWarning(msg);
      showToast(msg, 'error');
      await refresh();
      const e = await apiFetch<{ events: EventRow[] }>(
        `/api/platform/demo-leads/${selected.id}/events`
      ).catch(() => null);
      if (e) setEvents(e.events);
    } finally {
      setSaving(false);
    }
  };

  const card = 'pg-card-static min-w-0 p-4 sm:p-5';

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1.2fr)_minmax(320px,.8fr)]">
      {/* Master Leads List (hidden on <xl when a lead is actively selected on mobile) */}
      <section className={`${card} ${selected ? 'hidden xl:block' : 'block'}`}>
        <div className="flex flex-col gap-3 border-b border-slate-200/80 pb-4 sm:flex-row sm:flex-wrap sm:items-end dark:border-slate-800">
          <div className="mr-auto">
            <h2 className="font-display text-lg font-bold">Demo requests</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">{total} total requests</p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:flex sm:items-center">
            <div className="relative min-w-0 sm:w-56">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                aria-label="Search demo leads"
                placeholder="Search hostel, contact, city..."
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                className={`${inputClass} mt-0 pl-9`}
              />
            </div>
            <Select
              aria-label="Filter demo leads by status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              className={`${inputClass} mt-0 sm:w-44`}
            >
              <option value="">All statuses</option>
              {statuses.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </Select>
          </div>
        </div>

        {error && (
          <p role="alert" className="mt-4 text-sm text-red-700 dark:text-red-400">
            {error}
          </p>
        )}

        {loading ? (
          <p className="py-8 text-center text-sm text-slate-500">Loading demo leads…</p>
        ) : (
          <div className="mt-4 space-y-2.5">
            {leads.map((lead) => (
              <button
                type="button"
                key={lead.id}
                onClick={() => choose(lead)}
                className={`w-full rounded-xl border p-3.5 text-left transition-colors ${
                  selectedId === lead.id
                    ? 'border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/30'
                    : 'border-slate-200 hover:bg-[#FAFCFB] dark:border-slate-700 dark:hover:bg-slate-800'
                }`}
              >
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="min-w-0 truncate text-sm text-slate-900 dark:text-white">
                    {lead.hostelName}
                  </strong>
                  <span className="flex items-center gap-1.5">
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        lead.requestedAccountTier === 'LISTING_ONLY'
                          ? 'bg-cyan-500/15 text-cyan-800 dark:text-cyan-300'
                          : 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                      }`}
                    >
                      {lead.requestedAccountTier === 'LISTING_ONLY' ? 'Listing Only' : 'Listing + Software'}
                    </span>
                    <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      {lead.status}
                    </span>
                  </span>
                </span>
                <span className="mt-1 block text-sm text-slate-600 dark:text-slate-300">
                  {lead.contactName} · {lead.city} · {lead.estimatedBedCount} beds
                </span>
                <span className="mt-1 block break-all text-xs text-slate-500 dark:text-slate-400">
                  {lead.email} · {formatDateDDMMYYYY(lead.createdAt)}
                </span>
              </button>
            ))}
            {!leads.length && (
              <p className="py-8 text-center text-sm text-slate-500">
                No demo requests match these filters.
              </p>
            )}
          </div>
        )}

        <div className="mt-4 flex flex-col gap-2 border-t border-slate-200/80 pt-3 text-sm sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
          <span className="text-xs text-slate-500">Page {page}</span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => p - 1)}
              className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold disabled:opacity-50 sm:flex-initial dark:border-slate-700"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={page * 25 >= total || loading}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold disabled:opacity-50 sm:flex-initial dark:border-slate-700"
            >
              <span>Next</span>
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      {/* Detail Pane (visible on xl+ or on <xl when a lead is selected) */}
      <section className={`${card} ${selected ? 'block' : 'hidden xl:block'}`}>
        {selected && (
          <button
            type="button"
            onClick={() => setSelectedId(null)}
            className="mb-4 inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 xl:hidden dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to demo requests</span>
          </button>
        )}

        {invitationLink && (
          <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            <p className="font-semibold">Local invitation link</p>
            <p className="mt-1 break-all text-xs">{invitationLink}</p>
            <button
              type="button"
              onClick={() => void navigator.clipboard.writeText(invitationLink)}
              className="mt-2 inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-400 px-3 py-1.5 text-xs font-semibold"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Copy link</span>
            </button>
          </div>
        )}

        {deliveryWarning && (
          <div
            role="alert"
            className="mb-4 rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
          >
            <p className="font-semibold">Owner invitation email delivery failed</p>
            <p className="mt-1 text-xs">{deliveryWarning}</p>
          </div>
        )}

        {!selected ? (
          <div className="py-12 text-center text-sm text-slate-500">
            Select a demo request to review its details.
          </div>
        ) : (
          <>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-display break-words text-lg font-bold text-slate-900 dark:text-white">
                  {selected.hostelName}
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  {selected.contactName} · {selected.city}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <span
                  className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                    selected.requestedAccountTier === 'LISTING_ONLY'
                      ? 'bg-cyan-500/15 text-cyan-800 dark:text-cyan-300'
                      : 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                  }`}
                >
                  {selected.requestedAccountTier === 'LISTING_ONLY' ? 'Listing Only' : 'Listing + Software'}
                </span>
                <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold dark:bg-slate-800">
                  {selected.status}
                </span>
              </div>
            </div>

            <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-xs text-slate-500">Email</dt>
                <dd className="break-all font-medium">{selected.email || '—'}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-slate-500">Phone</dt>
                <dd className="break-all font-medium">{selected.phone || '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Beds</dt>
                <dd className="font-mono font-semibold tabular-nums">
                  {selected.estimatedBedCount}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Contact preference</dt>
                <dd>{selected.contactPreference}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Source</dt>
                <dd>{selected.source}</dd>
              </div>
              {selected.convertedOrganizationId && (
                <div>
                  <dt className="text-xs text-slate-500">Organization ID</dt>
                  <dd className="font-mono tabular-nums">{selected.convertedOrganizationId}</dd>
                </div>
              )}
            </dl>

            <div className="mt-5 space-y-3">
              <label className="block text-sm font-medium">
                Lead status
                <Select
                  disabled={selected.status === 'CONVERTED'}
                  value={leadStatus}
                  onChange={(e) => setLeadStatus(e.target.value)}
                  className={inputClass}
                >
                  {statuses.map((s) => (
                    <option key={s} value={s}>
                      {s === 'REJECTED' ? 'REJECTED (Not Interested)' : s}
                    </option>
                  ))}
                </Select>
              </label>

              <label className="block text-sm font-medium">
                Follow-up status
                <Select
                  disabled={selected.status === 'CONVERTED'}
                  value={followUpStatus}
                  onChange={(e) => setFollowUpStatus(e.target.value)}
                  className={inputClass}
                >
                  {['PENDING', 'SCHEDULED', 'COMPLETED'].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </Select>
              </label>

              <label className="block text-sm font-medium">
                Follow-up date
                <input
                  type="datetime-local"
                  disabled={selected.status === 'CONVERTED'}
                  value={followUpAt}
                  onChange={(e) => setFollowUpAt(e.target.value)}
                  className={inputClass}
                />
              </label>

              <label className="block text-sm font-medium">
                Assign / Owner note
                <input
                  maxLength={200}
                  disabled={selected.status === 'CONVERTED'}
                  placeholder="e.g. Assigned to Onboarding Rep (AP)"
                  value={assignedNote}
                  onChange={(e) => setAssignedNote(e.target.value)}
                  className={inputClass}
                />
              </label>

              <label className="block text-sm font-medium">
                Internal notes
                <textarea
                  maxLength={4000}
                  rows={4}
                  disabled={selected.status === 'CONVERTED'}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className={inputClass}
                />
              </label>

              <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:flex-wrap">
                <button
                  type="button"
                  disabled={saving || selected.status === 'CONVERTED'}
                  onClick={() => void save()}
                  className="min-h-[42px] rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
                >
                  {saving ? 'Saving…' : 'Save updates'}
                </button>
                <button
                  type="button"
                  disabled={saving || selected.status === 'CONVERTED'}
                  onClick={() => void markDemoCompleted()}
                  className="min-h-[42px] rounded-xl border border-emerald-300 bg-emerald-50/70 px-4 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
                >
                  Mark Demo Completed
                </button>
                <button
                  type="button"
                  disabled={saving || selected.status === 'CONVERTED'}
                  onClick={openConvertModal}
                  className="min-h-[42px] rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  Convert and invite owner
                </button>
              </div>

              {selected.status === 'CONVERTED' && (
                <div className="rounded-xl border border-slate-200 bg-[#FAFCFB] p-3.5 text-sm dark:border-slate-700 dark:bg-slate-950">
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                    Owner invitation email (editable for retry)
                    <input
                      type="email"
                      value={retryEmail}
                      onChange={(e) => setRetryEmail(e.target.value)}
                      placeholder="owner@example.com"
                      className={inputClass}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void retryInvitation()}
                    className="mt-2.5 min-h-[40px] w-full rounded-xl border border-emerald-600 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50 sm:w-auto dark:border-emerald-500 dark:text-emerald-300 dark:hover:bg-emerald-950/40"
                  >
                    {saving ? 'Sending invitation…' : 'Retry / Resend owner invitation'}
                  </button>
                </div>
              )}
            </div>

            <div className="mt-6 border-t pt-4 dark:border-slate-800">
              <h3 className="font-display text-sm font-bold">Lead activity</h3>
              {events.length ? (
                <ul className="mt-2 space-y-2">
                  {events.map((event, i) => (
                    <li key={`${event.createdAt}-${i}`} className="break-words text-xs">
                      <span className="font-medium">{event.eventType.replaceAll('_', ' ')}</span>
                      {event.fromStatus && ` · ${event.fromStatus} → ${event.toStatus}`}
                      <span className="text-slate-500"> · {formatDateTimeIST(event.createdAt)}</span>
                      {event.note && (
                        <p className="mt-0.5 text-slate-600 dark:text-slate-300">{event.note}</p>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-slate-500">No activity has been recorded.</p>
              )}
            </div>
          </>
        )}
      </section>

      {/* Convert & Invite Owner Modal */}
      <AccessibleModal
        open={convertModalOpen && selected !== null}
        busy={saving}
        onClose={() => setConvertModalOpen(false)}
        ariaLabel="Convert demo lead to organization"
        className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      >
        <div className="w-full max-w-md rounded-t-2xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Convert {selected?.hostelName}?
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Creates an organization and sends a single-use activation invitation link to the owner.
          </p>
          <form onSubmit={confirmConvert} className="mt-4 space-y-3">
            <label className="block text-xs font-semibold">
              Owner email
              <input
                type="email"
                required
                placeholder="owner@hostel.com"
                value={convertEmailInput}
                onChange={(e) => setConvertEmailInput(e.target.value)}
                className={inputClass}
              />
            </label>
            <label className="block text-xs font-semibold">
              Provisioned account tier
              <Select
                value={convertAccountTier}
                onChange={(e) =>
                  setConvertAccountTier(
                    e.target.value === 'LISTING_ONLY' ? 'LISTING_ONLY' : 'LISTING_AND_SOFTWARE'
                  )
                }
                className={inputClass}
              >
                <option value="LISTING_AND_SOFTWARE">Listing + Software (Full Platform + Free Listing)</option>
                <option value="LISTING_ONLY">Listing Only (Public Directory + Student Enquiries)</option>
              </Select>
            </label>
            {convertError && (
              <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-400">
                {convertError}
              </p>
            )}
            <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                disabled={saving}
                onClick={() => setConvertModalOpen(false)}
                className="min-h-[42px] rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[42px] rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
              >
                {saving ? 'Converting…' : 'Create org & invite owner'}
              </button>
            </div>
          </form>
        </div>
      </AccessibleModal>
    </div>
  );
}
