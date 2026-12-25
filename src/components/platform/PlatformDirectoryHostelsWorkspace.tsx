import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Mail,
  MapPin,
  Plus,
  Search,
  Send,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import { Select } from '../ui/Select';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import { formatDateTimeIST, formatINR } from '../../lib/format';

interface DirectoryHostelRow {
  id: number;
  organizationId: number;
  name: string;
  slug: string;
  address: string;
  locality: string;
  city: string;
  genderType: 'BOYS' | 'GIRLS' | 'COED';
  nearbyLandmarks: string[];
  amenities: string[];
  description: string;
  roomPricingSummary: Array<{ sharingType: string; monthlyRent: number; acAvailable?: boolean }>;
  isPublic: boolean;
  listingOrigin: string;
  ownerClaimStatus: 'UNCLAIMED' | 'CLAIMED' | 'CONFIGURED';
  ownerConfiguredAt: string | null;
  accountTier: string;
  createdAt: string;
}

interface HostelClaimRequestRow {
  id: number;
  propertyId: number;
  organizationId: number;
  propertyName: string;
  propertySlug: string;
  locality: string;
  city: string;
  claimantName: string;
  claimantEmail: string;
  claimantPhone: string;
  verificationNote: string;
  requestedAccountTier: 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE';
  status: 'PENDING' | 'INVITATION_SENT' | 'APPROVED' | 'REJECTED';
  createdAt: string;
}

const inputClass =
  'mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white';

export function PlatformDirectoryHostelsWorkspace() {
  const { showToast } = useToast();
  const [hostels, setHostels] = useState<DirectoryHostelRow[]>([]);
  const [claims, setClaims] = useState<HostelClaimRequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState<'hostels' | 'claims'>('hostels');

  // Create Hostel Form
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({
    name: '',
    locality: '',
    city: '',
    address: '',
    genderType: 'BOYS' as 'BOYS' | 'GIRLS' | 'COED',
    landmarksText: '',
    indicativeRentMin: '',
    indicativeRentMax: '',
    description: '',
    isPublic: true,
  });

  // Activation / Handover Modal
  const [activationTarget, setActivationTarget] = useState<{
    propertyId: number;
    hostelName: string;
    locality: string;
    city: string;
    claimId?: number;
  } | null>(null);
  const [activationForm, setActivationForm] = useState({
    ownerName: '',
    ownerEmail: '',
    ownerPhone: '',
    accountTier: 'LISTING_ONLY' as 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE',
  });
  const [sendingActivation, setSendingActivation] = useState(false);
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        hostels: DirectoryHostelRow[];
        claimRequests: HostelClaimRequestRow[];
      }>('/api/platform/directory-hostels');
      setHostels(res.hostels);
      setClaims(res.claimRequests);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load curated directory hostels.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    try {
      const landmarks = form.landmarksText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 12);
      const minRent = Number(form.indicativeRentMin || 0);
      const maxRent = Number(form.indicativeRentMax || 0);

      await apiFetch('/api/platform/directory-hostels', {
        method: 'POST',
        body: JSON.stringify({
          name: form.name.trim(),
          locality: form.locality.trim(),
          city: form.city.trim(),
          address: form.address.trim(),
          genderType: form.genderType,
          nearbyLandmarks: landmarks,
          indicativeRentMin: Number.isFinite(minRent) ? Math.max(0, Math.round(minRent)) : 0,
          indicativeRentMax: Number.isFinite(maxRent) ? Math.max(0, Math.round(maxRent)) : 0,
          description: form.description.trim(),
          isPublic: form.isPublic,
        }),
      });
      showToast('Directory hostel created! Owners can now claim & configure it anytime.');
      setCreateOpen(false);
      setForm({
        name: '',
        locality: '',
        city: '',
        address: '',
        genderType: 'BOYS',
        landmarksText: '',
        indicativeRentMin: '',
        indicativeRentMax: '',
        description: '',
        isPublic: true,
      });
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create hostel', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleVisibility = async (row: DirectoryHostelRow) => {
    try {
      await apiFetch(`/api/platform/directory-hostels/${row.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isPublic: !row.isPublic }),
      });
      showToast(
        !row.isPublic
          ? `"${row.name}" is now visible in public hostel search.`
          : `"${row.name}" is now hidden from public search.`
      );
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not toggle visibility', 'error');
    }
  };

  const handleDeleteUnclaimed = async (row: DirectoryHostelRow) => {
    if (!window.confirm(`Remove unclaimed reference hostel "${row.name}"?`)) return;
    try {
      await apiFetch(`/api/platform/directory-hostels/${row.id}`, { method: 'DELETE' });
      showToast(`Removed "${row.name}" from directory.`);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not delete hostel', 'error');
    }
  };

  const openActivationModal = (opts: {
    propertyId: number;
    hostelName: string;
    locality: string;
    city: string;
    claimId?: number;
    ownerName?: string;
    ownerEmail?: string;
    ownerPhone?: string;
    accountTier?: 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE';
  }) => {
    setGeneratedLink(null);
    setActivationTarget({
      propertyId: opts.propertyId,
      hostelName: opts.hostelName,
      locality: opts.locality,
      city: opts.city,
      claimId: opts.claimId,
    });
    setActivationForm({
      ownerName: opts.ownerName ?? '',
      ownerEmail: opts.ownerEmail ?? '',
      ownerPhone: opts.ownerPhone ?? '',
      accountTier: opts.accountTier ?? 'LISTING_ONLY',
    });
  };

  const handleSendActivation = async (e: FormEvent) => {
    e.preventDefault();
    if (!activationTarget || sendingActivation) return;
    setSendingActivation(true);
    try {
      const res = await apiFetch<{ message: string; invitationUrl?: string }>(
        `/api/platform/directory-hostels/${activationTarget.propertyId}/send-activation`,
        {
          method: 'POST',
          body: JSON.stringify(activationForm),
        }
      );
      showToast(res.message || 'Activation email link sent to hostel owner.');
      if (res.invitationUrl) {
        setGeneratedLink(res.invitationUrl);
      } else {
        setActivationTarget(null);
      }
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not send activation link', 'error');
    } finally {
      setSendingActivation(false);
    }
  };

  const handleRejectClaim = async (claimId: number) => {
    try {
      await apiFetch(`/api/platform/directory-hostels/claims/${claimId}/reject`, {
        method: 'POST',
      });
      showToast('Claim request rejected.');
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to reject request', 'error');
    }
  };

  const pendingClaimsCount = claims.filter((c) => c.status === 'PENDING').length;
  const filteredHostels = hostels.filter((h) => {
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return (
      h.name.toLowerCase().includes(q) ||
      h.locality.toLowerCase().includes(q) ||
      h.city.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 rounded-2xl border border-amber-500/30 bg-amber-50/70 p-4 dark:border-amber-800/40 dark:bg-amber-950/20 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
            Area Hostel Directory Manager (No Owner Account Needed Upfront)
          </p>
          <p className="mt-1 text-xs text-amber-800/90 dark:text-amber-300/90">
            Seed local hostels with name, area, and reference info so students never see an empty
            search list. Mobile numbers, Instagram/YouTube links, and exact bed counts stay owner-only
            until you send a handover activation link.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B]"
        >
          <Plus className="h-4 w-4" />
          <span>Add Area Hostel</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-800 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => setActiveTab('hostels')}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'hostels'
                ? 'bg-[#065F46] text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            Curated Hostels ({hostels.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('claims')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'claims'
                ? 'bg-[#065F46] text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            <span>Owner Handover Requests</span>
            {pendingClaimsCount > 0 && (
              <span className="rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-bold text-white">
                {pendingClaimsCount}
              </span>
            )}
          </button>
        </div>

        {activeTab === 'hostels' && (
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search hostel, locality, city..."
              className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-white"
            />
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          Loading directory hostels...
        </div>
      ) : activeTab === 'hostels' ? (
        filteredHostels.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
            <Building2 className="mx-auto h-10 w-10 text-slate-400" />
            <p className="mt-3 font-display text-base font-bold text-slate-900 dark:text-white">
              No curated area hostels added yet
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Click “Add Area Hostel” to list local hostels so students see real results in that area.
            </p>
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {filteredHostels.map((h) => {
              const rents = (h.roomPricingSummary || []).map((r) => r.monthlyRent).filter((n) => n > 0);
              const minRent = rents.length ? Math.min(...rents) : 0;
              return (
                <div
                  key={h.id}
                  className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900"
                >
                  <div>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                          {h.name}
                        </h3>
                        <p className="mt-0.5 flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
                          <MapPin className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            {h.locality}, {h.city} · {h.genderType}
                          </span>
                        </p>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          h.ownerClaimStatus === 'CONFIGURED'
                            ? 'bg-emerald-500/15 text-[#065F46] dark:text-emerald-300'
                            : h.ownerClaimStatus === 'CLAIMED'
                              ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                              : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {h.ownerClaimStatus === 'CONFIGURED'
                          ? 'Owner Configured'
                          : h.ownerClaimStatus === 'CLAIMED'
                            ? 'Claimed (Setup Pending)'
                            : 'Unclaimed Reference'}
                      </span>
                    </div>

                    {h.nearbyLandmarks.length > 0 && (
                      <p className="mt-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                        Landmarks: {h.nearbyLandmarks.join(' · ')}
                      </p>
                    )}

                    <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
                      Reference tariff: {minRent > 0 ? `${formatINR(minRent)}+/mo` : 'Not set (Owner to configure)'}
                    </p>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleToggleVisibility(h)}
                        className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                          h.isPublic
                            ? 'border-emerald-600/40 bg-emerald-50 text-[#065F46] dark:bg-emerald-950/50 dark:text-emerald-300'
                            : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {h.isPublic ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                        <span>{h.isPublic ? 'Visible ON' : 'Hidden OFF'}</span>
                      </button>

                      <a
                        href={`/pg/${h.slug}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[34px] items-center rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        Preview Page ↗
                      </a>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {h.ownerClaimStatus === 'UNCLAIMED' && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              openActivationModal({
                                propertyId: h.id,
                                hostelName: h.name,
                                locality: h.locality,
                                city: h.city,
                              })
                            }
                            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#065F46] px-3 py-1 text-xs font-semibold text-white hover:bg-[#064E3B]"
                          >
                            <Send className="h-3.5 w-3.5" />
                            <span>Send Activation</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteUnclaimed(h)}
                            aria-label={`Remove ${h.name}`}
                            className="inline-flex min-h-[34px] items-center rounded-lg border border-rose-200 p-2 text-rose-600 hover:bg-rose-50 dark:border-rose-900/50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : claims.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
          <Mail className="mx-auto h-10 w-10 text-slate-400" />
          <p className="mt-3 font-display text-base font-bold text-slate-900 dark:text-white">
            No owner handover requests yet
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            When an owner clicks “Claim / Request Handover” on their reference page, it appears here.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {claims.map((c) => (
            <div
              key={c.id}
              className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                    {c.propertyName} ({c.locality}, {c.city})
                  </h4>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      c.status === 'PENDING'
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : c.status === 'INVITATION_SENT'
                          ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                          : c.status === 'APPROVED'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {c.status}
                  </span>
                </div>
                <p className="text-xs text-slate-700 dark:text-slate-300">
                  Owner: <strong>{c.claimantName}</strong> · {c.claimantEmail} · {c.claimantPhone}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Requested plan: {c.requestedAccountTier} · Submitted {formatDateTimeIST(c.createdAt)}
                </p>
                {c.verificationNote && (
                  <p className="mt-1 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    Note: {c.verificationNote}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {c.status === 'PENDING' && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        openActivationModal({
                          propertyId: c.propertyId,
                          hostelName: c.propertyName,
                          locality: c.locality,
                          city: c.city,
                          claimId: c.id,
                          ownerName: c.claimantName,
                          ownerEmail: c.claimantEmail,
                          ownerPhone: c.claimantPhone,
                          accountTier: c.requestedAccountTier,
                        })
                      }
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#065F46] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#064E3B]"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Approve &amp; Send Activation</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRejectClaim(c.id)}
                      className="inline-flex min-h-[38px] items-center rounded-xl border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-900/50 dark:text-rose-300 dark:hover:bg-rose-950/30"
                    >
                      Reject
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add Area Hostel Modal */}
      <AccessibleModal
        open={createOpen}
        busy={creating}
        onClose={() => !creating && setCreateOpen(false)}
        ariaLabel="Add Area Directory Hostel"
      >
        <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-4">
            <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Add Area Directory Hostel
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Add basic public info only. Mobile number, Instagram, YouTube, and exact beds remain locked for the real owner.
            </p>
          </div>
          <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Hostel Name *
              </label>
              <input
                required
                className={inputClass}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. Sri Sai Vignan Boys Hostel"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Area / Village / Locality *
              </label>
              <input
                required
                className={inputClass}
                value={form.locality}
                onChange={(e) => setForm({ ...form, locality: e.target.value })}
                placeholder="e.g. Vadlamudi"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                City / District *
              </label>
              <input
                required
                className={inputClass}
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
                placeholder="e.g. Guntur"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Category *
              </label>
              <Select
                value={form.genderType}
                onChange={(e) =>
                  setForm({ ...form, genderType: e.target.value as 'BOYS' | 'GIRLS' | 'COED' })
                }
                className={inputClass}
              >
                <option value="BOYS">Boys Hostel</option>
                <option value="GIRLS">Girls Hostel</option>
                <option value="COED">Co-Ed Hostel</option>
              </Select>
            </div>

            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Nearby College / Landmarks
              </label>
              <input
                className={inputClass}
                value={form.landmarksText}
                onChange={(e) => setForm({ ...form, landmarksText: e.target.value })}
                placeholder="e.g. Vignan University Gate, Vadlamudi"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Street Address (optional)
              </label>
              <input
                className={inputClass}
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
                placeholder="Opp. Main Gate, Vadlamudi Road"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Indicative Min Rent (₹/mo, optional)
              </label>
              <input
                type="number"
                min={0}
                className={inputClass}
                value={form.indicativeRentMin}
                onChange={(e) => setForm({ ...form, indicativeRentMin: e.target.value })}
                placeholder="e.g. 6000"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Indicative Max Rent (₹/mo, optional)
              </label>
              <input
                type="number"
                min={0}
                className={inputClass}
                value={form.indicativeRentMax}
                onChange={(e) => setForm({ ...form, indicativeRentMax: e.target.value })}
                placeholder="e.g. 8500"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Short Reference Description (optional)
              </label>
              <textarea
                rows={2}
                className={inputClass}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="Reference location listing — ask the owner to configure verified details."
              />
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-semibold text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
            <input
              type="checkbox"
              checked={form.isPublic}
              onChange={(e) => setForm({ ...form, isPublic: e.target.checked })}
              className="h-4 w-4 accent-emerald-600"
            />
            <span>Make visible in public hostel directory right away</span>
          </label>

          <div className="rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-2 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
            <ShieldAlert className="mr-1 inline h-3.5 w-3.5 text-amber-600" />
            Owner phone, Instagram, Facebook, YouTube, and exact room/bed counts are disabled here so
            only the hostel owner configures them after claiming.
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={creating}
              onClick={() => setCreateOpen(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
            >
              {creating ? 'Creating...' : 'Create Directory Listing'}
            </button>
          </div>
        </form>
        </div>
      </AccessibleModal>

      {/* Send Handover / Activation Email Link Modal */}
      <AccessibleModal
        open={activationTarget !== null}
        busy={sendingActivation}
        onClose={() => !sendingActivation && setActivationTarget(null)}
        ariaLabel="Send Hostel Activation Link"
      >
        <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-4">
            <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Send Hostel Activation Link
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {activationTarget
                ? `Email the activation link to hand over "${activationTarget.hostelName}" (${activationTarget.locality}, ${activationTarget.city}).`
                : ''}
            </p>
          </div>
          <form onSubmit={handleSendActivation} className="space-y-4">
          <div>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Owner Name *
            </label>
            <input
              required
              className={inputClass}
              value={activationForm.ownerName}
              onChange={(e) => setActivationForm({ ...activationForm, ownerName: e.target.value })}
              placeholder="e.g. Ramesh Chowdary"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Owner Email (Activation Link Destination) *
            </label>
            <input
              type="email"
              required
              className={inputClass}
              value={activationForm.ownerEmail}
              onChange={(e) => setActivationForm({ ...activationForm, ownerEmail: e.target.value })}
              placeholder="owner@hostel.com"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Owner Mobile (optional — owner can customize later)
            </label>
            <input
              type="tel"
              className={inputClass}
              value={activationForm.ownerPhone}
              onChange={(e) => setActivationForm({ ...activationForm, ownerPhone: e.target.value })}
              placeholder="10-digit mobile"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Initial Account Mode *
            </label>
            <Select
              value={activationForm.accountTier}
              onChange={(e) =>
                setActivationForm({
                  ...activationForm,
                  accountTier: e.target.value as 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE',
                })
              }
              className={inputClass}
            >
              <option value="LISTING_ONLY">Free Public Listing (Contacts, Socials &amp; 0–9 / 10+ Beds)</option>
              <option value="LISTING_AND_SOFTWARE">Listing + Full Software (30-Day Trial)</option>
            </Select>
          </div>

          {generatedLink && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-50 p-3 text-xs dark:bg-emerald-950/30">
              <p className="font-semibold text-[#065F46] dark:text-emerald-300">
                Activation Link Ready (Copy / Share):
              </p>
              <div className="mt-1.5 flex items-center gap-2">
                <input
                  readOnly
                  value={generatedLink}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-900"
                />
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(generatedLink);
                    showToast('Activation link copied!');
                  }}
                  className="shrink-0 rounded-lg bg-[#065F46] px-2.5 py-1.5 font-semibold text-white"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={sendingActivation}
              onClick={() => setActivationTarget(null)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-300"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={sendingActivation}
              className="rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
            >
              {sendingActivation ? 'Sending...' : 'Issue Activation Link'}
            </button>
          </div>
        </form>
        </div>
      </AccessibleModal>
    </div>
  );
}
