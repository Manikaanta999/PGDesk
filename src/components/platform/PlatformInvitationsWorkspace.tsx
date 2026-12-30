import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Copy, Search } from 'lucide-react';
import { Select } from '../ui/Select';
import { AccessibleModal } from '../ui/AccessibleModal';
import { formatDateDDMMYYYY, formatDateTimeIST } from '../../lib/format';
import { apiFetch } from '../../lib/api';
import { createClientIdempotencyKey } from '../../lib/duplicateProtection';
import { useToast } from '../../context/ToastContext';

type InvitationRow = {
  id: number;
  organizationId: number;
  organizationName: string;
  name: string;
  email: string;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  expiredAt: string | null;
  ownerActivated: boolean;
  ownerLastLoginAt: string | null;
  status: 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED';
};

const inputClass =
  'min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

export function PlatformInvitationsWorkspace() {
  const { showToast } = useToast();
  const [rows, setRows] = useState<InvitationRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ALL');
  const [organizationId, setOrganizationId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [invitationLink, setInvitationLink] = useState<string | null>(null);

  const [revokeTarget, setRevokeTarget] = useState<InvitationRow | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<number | null>(null);
  const revokeInFlightRef = useRef(false);
  const resendInFlightRef = useRef<number | null>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    const q = new URLSearchParams({ page: String(page), limit: '25', search, status });
    if (organizationId) q.set('organizationId', organizationId);
    apiFetch<{ invitations: InvitationRow[]; total: number }>(`/api/platform/invitations?${q}`)
      .then((r) => {
        if (live) {
          setRows(r.invitations);
          setTotal(r.total);
          setError(null);
        }
      })
      .catch((e) => {
        if (live) setError(e instanceof Error ? e.message : 'Invitation history is unavailable.');
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [page, search, status, organizationId, reload]);

  const submitRevoke = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!revokeTarget || revokeTarget.status !== 'PENDING' || modalBusy || revokeInFlightRef.current) return;
    if (!revokeReason.trim()) {
      setModalError('A revocation reason is required.');
      return;
    }
    revokeInFlightRef.current = true;
    setModalBusy(true);
    setModalError(null);
    try {
      await apiFetch(`/api/platform/invitations/${revokeTarget.id}/revoke`, {
        method: 'POST',
        body: JSON.stringify({ reason: revokeReason.trim() }),
      });
      showToast('Invitation revoked.');
      setRevokeTarget(null);
      setRevokeReason('');
      setReload((n) => n + 1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invitation could not be revoked.';
      setModalError(msg);
      showToast(msg, 'error');
    } finally {
      revokeInFlightRef.current = false;
      setModalBusy(false);
    }
  };

  const reinvite = async (row: InvitationRow) => {
    if (!['PENDING', 'EXPIRED', 'REVOKED'].includes(row.status)) return;
    if (resendInFlightRef.current === row.id || resendingId === row.id) return;
    resendInFlightRef.current = row.id;
    setResendingId(row.id);
    setInvitationLink(null);
    try {
      const res = await apiFetch<{ message: string; invitationUrl?: string }>(
        `/api/platform/invitations/${row.id}/resend`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': createClientIdempotencyKey(`resend-${row.id}`) },
          body: JSON.stringify({}),
        }
      );
      showToast(res.message || 'Replacement invitation sent with a fresh 24h token.');
      setInvitationLink(res.invitationUrl ?? null);
      setReload((n) => n + 1);
    } catch (e) {
      showToast(
        e instanceof Error ? e.message : 'Replacement invitation could not be sent.',
        'error'
      );
    } finally {
      resendInFlightRef.current = null;
      setResendingId(null);
    }
  };

  return (
    <section className="pg-card-static p-4 sm:p-5">
      {invitationLink && (
        <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <p className="font-semibold">Local invitation link (copy &amp; share)</p>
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

      <div className="flex flex-col gap-3 border-b border-slate-200/80 pb-4 lg:flex-row lg:items-end lg:justify-between dark:border-slate-800">
        <div>
          <h2 className="font-display text-lg font-bold sm:text-xl">Owner invitations</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {total} invitations across customer organizations.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <div className="relative min-w-0 sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              aria-label="Search organization or owner"
              placeholder="Search org or owner email"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              className={`${inputClass} pl-9`}
            />
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
            <input
              aria-label="Filter by organization ID"
              inputMode="numeric"
              placeholder="Org ID"
              value={organizationId}
              onChange={(e) => {
                setOrganizationId(e.target.value);
                setPage(1);
              }}
              className={`${inputClass} sm:w-28`}
            />
            <Select
              aria-label="Filter invitation status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              className={`${inputClass} sm:w-36`}
            >
              {['ALL', 'PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </Select>
          </div>
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-4 text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}

      {loading ? (
        <p className="py-8 text-center text-sm text-slate-500">Loading invitations…</p>
      ) : (
        <>
          {/* Mobile Cards */}
          <div className="mt-4 space-y-3 md:hidden">
            {rows.map((row) => (
              <article
                key={row.id}
                className="rounded-xl border border-slate-200/90 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950/60"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-bold text-slate-900 dark:text-white">
                      {row.organizationName}
                    </h3>
                    <p className="font-mono text-xs text-slate-500">Org #{row.organizationId}</p>
                  </div>
                  <span className="shrink-0 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    {row.status}
                  </span>
                </div>

                <div className="mt-2 text-xs">
                  <p className="font-medium text-slate-800 dark:text-slate-200">{row.name}</p>
                  <p className="break-all text-slate-500">{row.email}</p>
                </div>

                <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <dt className="text-slate-500">Created</dt>
                    <dd className="tabular-nums">{formatDateTimeIST(row.createdAt)}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Expires</dt>
                    <dd className="tabular-nums">{formatDateTimeIST(row.expiresAt)}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-slate-500">Activation</dt>
                    <dd>
                      {row.status === 'ACCEPTED'
                        ? row.ownerActivated
                          ? `Active${row.ownerLastLoginAt ? ` · ${formatDateDDMMYYYY(row.ownerLastLoginAt)}` : ''}`
                          : 'Account inactive'
                        : '—'}
                    </dd>
                  </div>
                </dl>

                {row.status !== 'ACCEPTED' && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {row.status === 'PENDING' && (
                      <button
                        type="button"
                        onClick={() => {
                          setModalError(null);
                          setRevokeReason('');
                          setRevokeTarget(row);
                        }}
                        className="min-h-[38px] flex-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium dark:border-slate-700"
                      >
                        Revoke
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={resendingId === row.id}
                      onClick={() => void reinvite(row)}
                      className="min-h-[38px] flex-1 rounded-xl bg-[#065F46] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
                    >
                      {resendingId === row.id ? 'Sending...' : 'Re-invite'}
                    </button>
                  </div>
                )}
              </article>
            ))}
            {!rows.length && (
              <p className="py-8 text-center text-sm text-slate-500">
                No invitations match these filters.
              </p>
            )}
          </div>

          {/* Desktop Table */}
          <div className="mt-4 hidden overflow-x-auto md:block">
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead>
                <tr className="border-b text-xs uppercase text-slate-500 dark:border-slate-800">
                  <th className="p-3">Organization</th>
                  <th className="p-3">Owner</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Created</th>
                  <th className="p-3">Expires</th>
                  <th className="p-3">Activation</th>
                  <th className="p-3">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-b dark:border-slate-800">
                    <td className="p-3">
                      {row.organizationName}
                      <div className="font-mono text-xs text-slate-500">
                        Organization #{row.organizationId}
                      </div>
                    </td>
                    <td className="p-3">
                      {row.name}
                      <div className="text-xs text-slate-500">{row.email}</div>
                    </td>
                    <td className="p-3 text-xs font-semibold">{row.status}</td>
                    <td className="p-3 text-xs tabular-nums">{formatDateTimeIST(row.createdAt)}</td>
                    <td className="p-3 text-xs tabular-nums">{formatDateTimeIST(row.expiresAt)}</td>
                    <td className="p-3 text-xs">
                      {row.status === 'ACCEPTED'
                        ? row.ownerActivated
                          ? `Active${row.ownerLastLoginAt ? ` · ${formatDateDDMMYYYY(row.ownerLastLoginAt)}` : ''}`
                          : 'Account inactive'
                        : '—'}
                    </td>
                    <td className="p-3">
                      <div className="flex gap-2">
                        {row.status === 'PENDING' && (
                          <button
                            type="button"
                            onClick={() => {
                              setModalError(null);
                              setRevokeReason('');
                              setRevokeTarget(row);
                            }}
                            className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium dark:border-slate-700"
                          >
                            Revoke
                          </button>
                        )}
                        {row.status !== 'ACCEPTED' && (
                          <button
                            type="button"
                            disabled={resendingId === row.id}
                            onClick={() => void reinvite(row)}
                            className="rounded-lg bg-[#065F46] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
                          >
                            {resendingId === row.id ? 'Sending...' : 'Re-invite'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {!rows.length && (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-slate-500">
                      No invitations match these filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      <div className="mt-4 flex flex-col gap-3 border-t border-slate-200/80 pt-3 text-sm sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
        <span className="text-xs text-slate-500 tabular-nums">
          Page {page} · {total} invitations
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => setPage((n) => n - 1)}
            className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold disabled:opacity-50 sm:flex-initial dark:border-slate-700"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            <span>Previous</span>
          </button>
          <button
            type="button"
            disabled={page * 25 >= total || loading}
            onClick={() => setPage((n) => n + 1)}
            className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold disabled:opacity-50 sm:flex-initial dark:border-slate-700"
          >
            <span>Next</span>
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Revoke Invitation Modal */}
      <AccessibleModal
        open={revokeTarget !== null}
        busy={modalBusy}
        onClose={() => setRevokeTarget(null)}
        ariaLabel="Revoke owner invitation"
        className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      >
        <div className="w-full max-w-md rounded-t-2xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Revoke invitation?
          </h3>
          <p className="mt-1 break-all text-xs text-slate-500 dark:text-slate-400">
            {revokeTarget?.organizationName} · {revokeTarget?.email}
          </p>
          <form onSubmit={submitRevoke} className="mt-4 space-y-3">
            <label className="block text-xs font-semibold">
              Reason for revoking
              <textarea
                required
                minLength={2}
                rows={3}
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
                className={`${inputClass} mt-1`}
              />
            </label>
            {modalError && (
              <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-400">
                {modalError}
              </p>
            )}
            <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                disabled={modalBusy}
                onClick={() => setRevokeTarget(null)}
                className="min-h-[42px] rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={modalBusy}
                className="min-h-[42px] rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
              >
                {modalBusy ? 'Revoking…' : 'Confirm revoke'}
              </button>
            </div>
          </form>
        </div>
      </AccessibleModal>
    </section>
  );
}
