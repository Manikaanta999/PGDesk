import { FormEvent, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, Copy, Eye, Search, X } from 'lucide-react';
import { Select } from '../components/ui/Select';
import { AccessibleModal } from '../components/ui/AccessibleModal';
import { ErrorRetryCard } from '../components/ui/ErrorRetryCard';
import { PageSkeleton } from '../components/ui/PageSkeleton';
import {
  PlatformAdminLayout,
  type PlatformAdminSection,
} from '../components/platform/PlatformAdminLayout';
import { PricingCatalogWorkspace } from '../components/platform/pricing/PricingCatalogWorkspace';
import { PlatformDemoLeadsWorkspace } from '../components/platform/PlatformDemoLeadsWorkspace';
import {
  PlatformAuditWorkspace,
  PlatformBusinessDashboard,
} from '../components/platform/PlatformBusinessWorkspace';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { useToast } from '../context/ToastContext';
import { formatDateDDMMYYYY, formatDateTimeIST } from '../lib/format';
import { apiFetch } from '../lib/api';
import { PlatformInvitationsWorkspace } from '../components/platform/PlatformInvitationsWorkspace';
import { PlatformNotificationPricingWorkspace } from '../components/platform/PlatformNotificationPricingWorkspace';
import { PlatformNotificationCommerceWorkspace } from '../components/platform/PlatformNotificationCommerceWorkspace';
import { PlatformCouponsWorkspace } from '../components/platform/PlatformCouponsWorkspace';
import { PlatformIntegrationsWorkspace } from '../components/platform/PlatformIntegrationsWorkspace';
import { PlatformDirectoryHostelsWorkspace } from '../components/platform/PlatformDirectoryHostelsWorkspace';
import { AboutPgMantraContent } from '../components/about/AboutPgMantraContent';
import { isPilotOrganization } from '../lib/subscriptionPolicy';

const inputClass =
  'mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white';

const SUBSCRIPTION_BADGE_MAP: Record<string, string> = {
  ACTIVE: 'bg-emerald-50 text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-300',
  TRIALING: 'bg-sky-50 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300',
  PILOT: 'bg-indigo-50 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300',
  PAST_DUE: 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  SUSPENDED: 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
  EXPIRED: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  CANCELLED: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
};

function statusBadgeClass(status: string) {
  return (
    SUBSCRIPTION_BADGE_MAP[status] ??
    'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
  );
}

function formatPaise(value: string): string {
  const paise = BigInt(value);
  const rupees = paise / 100n;
  const fraction = String(paise % 100n).padStart(2, '0');
  return `₹${new Intl.NumberFormat('en-IN').format(rupees)}.${fraction}`;
}

type OrganizationDetails = {
  organization: {
    id: number;
    name: string;
    slug: string;
    email: string;
    phone: string;
    address: string;
    createdAt: string;
    planTier: string;
    subscriptionStatus: string;
    commercialClassification?: string;
    pilotEntitlement?: boolean;
    trialStartedAt: string | null;
    trialEndsAt: string | null;
    renewalAt: string | null;
    graceEndsAt: string | null;
  };
  owners: Array<{
    id: number;
    name: string;
    email: string;
    phone: string | null;
    isActive: boolean;
    lastLoginAt: string | null;
  }>;
  operations: {
    propertyCount: number;
    roomCount: number;
    bedCount: number;
    occupiedBedCount: number;
    vacantBedCount: number;
    activeTenantCount: number;
  };
  subscription: null | {
    billingPeriod: string;
    activatedAt: string | null;
    pricingRuleId: string | null;
    pricingVersionId: string | null;
  };
  pricing: null | {
    assignmentType: string;
    ruleId: string;
    ruleName: string;
    pricingModel: string;
    perBedPaise: string | null;
    fixedPlatformPaise: string | null;
    effectiveFrom: string;
    effectiveTo: string | null;
  };
  couponAssignments: Array<{ name: string; isActive: boolean; createdAt: string }>;
  invoices: Array<{
    invoiceNumber: string;
    status: string;
    totalPaise: string;
    paidPaise: string;
    currency: string;
    dueDate: string;
    issuedAt: string;
  }>;
  paymentAttempts: Array<{
    status: string;
    provider: string;
    amountPaise: string;
    createdAt: string;
    completedAt: string | null;
  }>;
  subscriptionRefunds: Array<{
    id: number;
    provider: string;
    providerRefundId: string | null;
    amountPaise: string;
    status: string;
    reason: string;
    createdAt: string;
    processedAt: string | null;
  }>;
  notificationUsage: Array<{
    channel: string;
    messages: number;
    providerCostPaise: string;
    customerChargePaise: string;
  }>;
};

function OrganizationDetailsView({
  organizationId,
  onBack,
}: {
  organizationId: number;
  onBack: () => void;
}) {
  const { showToast } = useToast();
  const [details, setDetails] = useState<OrganizationDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [reconcilingRefundId, setReconcilingRefundId] = useState<number | null>(null);

  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editForm, setEditForm] = useState({ name: '', email: '', phone: '', address: '' });
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [statusModalAction, setStatusModalAction] = useState<'suspend' | 'reactivate' | 'convertPilot' | null>(null);
  const [statusReason, setStatusReason] = useState('');

  const [ownerModalTarget, setOwnerModalTarget] = useState<
    OrganizationDetails['owners'][number] | null
  >(null);
  const [ownerReason, setOwnerReason] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    apiFetch<OrganizationDetails>(`/api/platform/organizations/${organizationId}`)
      .then((data) => {
        if (!cancelled) {
          setDetails(data);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Organization details are unavailable.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [organizationId, reload]);

  if (loading) {
    return <PageSkeleton variant="detail" rows={6} label="Loading organization details" />;
  }

  if (error || !details) {
    return (
      <ErrorRetryCard
        title="Organization details unavailable"
        message={error ?? 'Organization not found.'}
        onRetry={() => setReload((v) => v + 1)}
        secondaryAction={
          <button
            type="button"
            onClick={onBack}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            Back to organizations
          </button>
        }
      />
    );
  }

  const { organization: org, operations: ops } = details;
  const card = 'pg-card-static p-4 sm:p-5';

  const openEditModal = () => {
    setEditForm({
      name: org.name,
      email: org.email,
      phone: org.phone,
      address: org.address,
    });
    setModalError(null);
    setEditModalOpen(true);
  };

  const submitEditOrganization = async (e: FormEvent) => {
    e.preventDefault();
    setModalBusy(true);
    setModalError(null);
    try {
      await apiFetch(`/api/platform/organizations/${organizationId}`, {
        method: 'PATCH',
        body: JSON.stringify(editForm),
      });
      showToast('Organization details updated.');
      setEditModalOpen(false);
      setReload((v) => v + 1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Organization update failed.';
      setModalError(msg);
      showToast(msg, 'error');
    } finally {
      setModalBusy(false);
    }
  };

  const submitOrganizationStatus = async (e: FormEvent) => {
    e.preventDefault();
    if (!statusModalAction || !statusReason.trim()) {
      setModalError('A reason is required.');
      return;
    }
    setModalBusy(true);
    setModalError(null);
    try {
      if (statusModalAction === 'convertPilot') {
        await apiFetch(`/api/platform/organizations/${organizationId}/convert-pilot-to-customer`, {
          method: 'POST',
          body: JSON.stringify({ reason: statusReason.trim() }),
        });
        showToast('Pilot organization converted to commercial customer trial.');
      } else {
        await apiFetch(`/api/platform/organizations/${organizationId}/${statusModalAction}`, {
          method: 'POST',
          body: JSON.stringify({ reason: statusReason.trim() }),
        });
        showToast(
          `Organization ${statusModalAction === 'suspend' ? 'suspended' : 'reactivated'}.`
        );
      }
      setStatusModalAction(null);
      setStatusReason('');
      setReload((v) => v + 1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Organization status update failed.';
      setModalError(msg);
      showToast(msg, 'error');
    } finally {
      setModalBusy(false);
    }
  };

  const submitOwnerStatus = async (e: FormEvent) => {
    e.preventDefault();
    if (!ownerModalTarget || !ownerReason.trim()) {
      setModalError('A reason is required.');
      return;
    }
    const isActive = !ownerModalTarget.isActive;
    setModalBusy(true);
    setModalError(null);
    try {
      await apiFetch(
        `/api/platform/organizations/${organizationId}/owners/${ownerModalTarget.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isActive, reason: ownerReason.trim() }),
        }
      );
      showToast(`Owner account ${isActive ? 'activated' : 'deactivated'}.`);
      setOwnerModalTarget(null);
      setOwnerReason('');
      setReload((v) => v + 1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Owner status update failed.';
      setModalError(msg);
      showToast(msg, 'error');
    } finally {
      setModalBusy(false);
    }
  };

  const reconcileRefund = async (refund: OrganizationDetails['subscriptionRefunds'][number]) => {
    if (!refund.providerRefundId) return;
    setReconcilingRefundId(refund.id);
    try {
      const result = await apiFetch<{ status: string; changed: boolean }>(
        `/api/platform/subscription-refunds/${encodeURIComponent(refund.providerRefundId)}/reconcile`,
        { method: 'POST' }
      );
      showToast(
        result.changed
          ? `Refund status reconciled: ${result.status}.`
          : `Provider still reports ${result.status}.`
      );
      setReload((value) => value + 1);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Refund status could not be reconciled.',
        'error'
      );
    } finally {
      setReconcilingRefundId(null);
    }
  };

  return (
    <div className="space-y-5">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        <span>Back to organizations</span>
      </button>

      <section className={card}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h2 className="font-display break-words text-xl font-bold text-slate-900 dark:text-white">
              {org.name}
            </h2>
            <p className="mt-0.5 break-all text-xs text-slate-500 sm:text-sm dark:text-slate-400">
              {org.slug} · Created {formatDateDDMMYYYY(org.createdAt)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={openEditModal}
              className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 sm:flex-initial dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              Edit details
            </button>
            {org.commercialClassification === 'PILOT' &&
              org.subscriptionStatus === 'PILOT' &&
              org.pilotEntitlement === true && (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setStatusReason('');
                    setStatusModalAction('convertPilot');
                  }}
                  className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-sm font-semibold text-indigo-800 hover:bg-indigo-100 sm:flex-initial dark:border-indigo-900/60 dark:bg-indigo-950/60 dark:text-indigo-200"
                >
                  Convert Pilot to Customer
                </button>
              )}
            {org.subscriptionStatus === 'SUSPENDED' ? (
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setStatusReason('');
                  setStatusModalAction('reactivate');
                }}
                className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-xl bg-[#065F46] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] sm:flex-initial"
              >
                Reactivate
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setStatusReason('');
                  setStatusModalAction('suspend');
                }}
                className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-xl border border-red-300 px-3.5 py-2 text-sm font-medium text-red-700 hover:bg-red-50 sm:flex-initial dark:border-red-900/60 dark:text-red-400"
              >
                Suspend
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            [
              'Subscription',
              isPilotOrganization(org)
                ? `${org.subscriptionStatus} · Free Pilot Access`
                : org.subscriptionStatus,
            ],
            [
              'Classification',
              org.commercialClassification ?? 'UNCLASSIFIED',
            ],
            ['Email', org.email],
            ['Phone', org.phone],
          ].map(([label, value]) => (
            <div
              key={label}
              className="min-w-0 rounded-xl bg-[#FAFCFB] p-3 text-sm dark:bg-slate-800/80"
            >
              <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
              <p className="mt-1 break-all font-medium text-slate-900 dark:text-white">{value}</p>
            </div>
          ))}
        </div>
        {org.address && (
          <p className="mt-3 break-words text-sm text-slate-600 dark:text-slate-300">
            {org.address}
          </p>
        )}
      </section>

      <section className={card}>
        <h3 className="font-display text-base font-semibold">Operations</h3>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {Object.entries({
            Properties: ops.propertyCount,
            Rooms: ops.roomCount,
            Beds: ops.bedCount,
            Occupied: ops.occupiedBedCount,
            Vacant: ops.vacantBedCount,
            'Active tenants': ops.activeTenantCount,
          }).map(([k, v]) => (
            <div key={k} className="rounded-xl bg-[#FAFCFB] p-3 dark:bg-slate-800/80">
              <p className="text-xs text-slate-500 dark:text-slate-400">{k}</p>
              <p className="mt-1 font-mono text-lg font-semibold tabular-nums">{v}</p>
            </div>
          ))}
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className={card}>
          <h3 className="font-display text-base font-semibold">Owners</h3>
          {details.owners.length ? (
            <ul className="mt-3 divide-y dark:divide-slate-800">
              {details.owners.map((owner) => (
                <li
                  key={owner.id}
                  className="flex flex-col gap-3 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="font-medium">
                      {owner.name}{' '}
                      <span
                        className={`ml-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          owner.isActive
                            ? 'bg-emerald-50 text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-300'
                            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                        }`}
                      >
                        {owner.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </p>
                    <p className="mt-0.5 break-all text-slate-700 dark:text-slate-300">
                      {owner.email}
                      {owner.phone ? ` · ${owner.phone}` : ''}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Last login:{' '}
                      {owner.lastLoginAt ? formatDateTimeIST(owner.lastLoginAt) : 'Not available'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setOwnerReason('');
                      setOwnerModalTarget(owner);
                    }}
                    className="inline-flex min-h-[38px] shrink-0 items-center justify-center rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    {owner.isActive ? 'Deactivate' : 'Activate'} account
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-slate-500">No owner account is recorded.</p>
          )}
        </section>

        <section className={card}>
          <h3 className="font-display text-base font-semibold">Subscription &amp; pricing</h3>
          <p className="mt-3 text-sm">
            Billing: {details.subscription?.billingPeriod ?? 'Not assigned'} · Activated:{' '}
            {details.subscription?.activatedAt
              ? formatDateDDMMYYYY(details.subscription.activatedAt)
              : '—'}
          </p>
          <p className="mt-1 text-sm">
            Trial: {org.trialStartedAt ? formatDateDDMMYYYY(org.trialStartedAt) : '—'} –{' '}
            {org.trialEndsAt ? formatDateDDMMYYYY(org.trialEndsAt) : '—'} · Renewal:{' '}
            {org.renewalAt ? formatDateDDMMYYYY(org.renewalAt) : '—'}
          </p>
          {details.pricing ? (
            <p className="mt-3 break-words text-sm">
              {details.pricing.ruleName} · {details.pricing.assignmentType} ·{' '}
              {details.pricing.pricingModel} · {formatPaise(details.pricing.perBedPaise ?? '0')}
              /bed · {formatPaise(details.pricing.fixedPlatformPaise ?? '0')} platform · Rule{' '}
              {details.pricing.ruleId}
            </p>
          ) : (
            <p className="mt-3 text-sm text-slate-500">
              No organization-specific pricing assignment.
            </p>
          )}
        </section>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className={card}>
          <h3 className="font-display text-base font-semibold">Coupon assignments</h3>
          {details.couponAssignments.length ? (
            <ul className="mt-3 space-y-2 text-sm">
              {details.couponAssignments.map((c, i) => (
                <li key={`${c.name}-${i}`} className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate">{c.name}</span>
                  <span className="shrink-0 text-xs font-medium">
                    {c.isActive ? 'Active' : 'Removed'}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-slate-500">No coupon assignments recorded.</p>
          )}
        </section>

        <section className={card}>
          <h3 className="font-display text-base font-semibold">Notification usage</h3>
          {details.notificationUsage.length ? (
            <ul className="mt-3 space-y-2 text-sm">
              {details.notificationUsage.map((row) => (
                <li
                  key={row.channel}
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <span>
                    {row.channel} · {row.messages} messages
                  </span>
                  <span className="font-mono text-xs tabular-nums">
                    {formatPaise(row.customerChargePaise)} charged
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-slate-500">No usage recorded.</p>
          )}
        </section>
      </div>

      <section className={card}>
        <h3 className="font-display text-base font-semibold">
          Subscription invoices and payment status
        </h3>
        {details.invoices.length ? (
          <>
            {/* Mobile Cards */}
            <div className="mt-3 space-y-3 md:hidden">
              {details.invoices.map((row) => (
                <div
                  key={row.invoiceNumber}
                  className="rounded-xl border border-slate-200/80 bg-[#FAFCFB] p-3.5 text-sm dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                      {row.invoiceNumber}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusBadgeClass(
                        row.status
                      )}`}
                    >
                      {row.status}
                    </span>
                  </div>
                  <dl className="mt-2.5 grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <dt className="text-slate-500">Total</dt>
                      <dd className="font-mono font-semibold tabular-nums">
                        {formatPaise(row.totalPaise)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Paid</dt>
                      <dd className="font-mono font-semibold tabular-nums">
                        {formatPaise(row.paidPaise)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Issued</dt>
                      <dd className="tabular-nums">{formatDateDDMMYYYY(row.issuedAt)}</dd>
                    </div>
                  </dl>
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="mt-3 hidden overflow-x-auto md:block">
              <table className="w-full min-w-[620px] text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-slate-500 dark:border-slate-800">
                    <th className="p-2.5">Invoice</th>
                    <th className="p-2.5">Status</th>
                    <th className="p-2.5">Total</th>
                    <th className="p-2.5">Paid</th>
                    <th className="p-2.5">Issued</th>
                  </tr>
                </thead>
                <tbody>
                  {details.invoices.map((row) => (
                    <tr key={row.invoiceNumber} className="border-b dark:border-slate-800">
                      <td className="p-2.5 font-mono text-xs">{row.invoiceNumber}</td>
                      <td className="p-2.5 text-xs font-semibold">{row.status}</td>
                      <td className="p-2.5 font-mono tabular-nums">
                        {formatPaise(row.totalPaise)}
                      </td>
                      <td className="p-2.5 font-mono tabular-nums">
                        {formatPaise(row.paidPaise)}
                      </td>
                      <td className="p-2.5 tabular-nums">{formatDateDDMMYYYY(row.issuedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="mt-3 text-sm text-slate-500">No subscription invoices recorded.</p>
        )}

        {details.paymentAttempts.length > 0 && (
          <ul className="mt-4 space-y-2 text-sm">
            {details.paymentAttempts.map((p, i) => (
              <li key={`${p.createdAt}-${i}`} className="break-words text-xs sm:text-sm">
                {p.provider} · {p.status} · {formatPaise(p.amountPaise)} ·{' '}
                {formatDateDDMMYYYY(p.createdAt)}
              </li>
            ))}
          </ul>
        )}

        {details.subscriptionRefunds.length > 0 && (
          <div className="mt-5 border-t pt-4 dark:border-slate-800">
            <h4 className="font-medium">Refunds and reconciliation</h4>
            <ul className="mt-2 space-y-2 text-sm">
              {details.subscriptionRefunds.map((refund) => (
                <li
                  key={refund.id}
                  className="flex flex-col gap-2 rounded-xl border border-slate-200/80 p-3 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800"
                >
                  <span className="min-w-0 break-words text-xs sm:text-sm">
                    {refund.provider} · {refund.status} · {formatPaise(refund.amountPaise)} ·{' '}
                    {formatDateDDMMYYYY(refund.createdAt)} · {refund.reason}
                  </span>
                  {refund.status === 'PENDING' &&
                    refund.providerRefundId &&
                    refund.provider !== 'MANUAL_ADMIN' && (
                      <button
                        type="button"
                        disabled={reconcilingRefundId === refund.id}
                        onClick={() => void reconcileRefund(refund)}
                        className="inline-flex min-h-[36px] shrink-0 items-center justify-center rounded-lg border px-3 py-1 text-xs font-medium disabled:opacity-50"
                      >
                        {reconcilingRefundId === refund.id
                          ? 'Checking…'
                          : 'Check provider status'}
                      </button>
                    )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Edit Organization Details Modal (mobile bottom-sheet / desktop dialog) */}
      <AccessibleModal
        open={editModalOpen}
        busy={modalBusy}
        onClose={() => setEditModalOpen(false)}
        ariaLabel="Edit organization details"
        className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      >
        <div className="w-full max-w-lg rounded-t-2xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
            <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Edit organization details
            </h3>
            <button
              type="button"
              disabled={modalBusy}
              onClick={() => setEditModalOpen(false)}
              aria-label="Close modal"
              className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <form onSubmit={submitEditOrganization} className="mt-4 space-y-3">
            <label className="block text-xs font-semibold">
              Organization name
              <input
                required
                minLength={2}
                value={editForm.name}
                onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                className={inputClass}
              />
            </label>
            <label className="block text-xs font-semibold">
              Billing / contact email
              <input
                required
                type="email"
                value={editForm.email}
                onChange={(e) => setEditForm((f) => ({ ...f, email: e.target.value }))}
                className={inputClass}
              />
            </label>
            <label className="block text-xs font-semibold">
              Contact phone
              <input
                value={editForm.phone}
                onChange={(e) => setEditForm((f) => ({ ...f, phone: e.target.value }))}
                className={inputClass}
              />
            </label>
            <label className="block text-xs font-semibold">
              Organization address
              <textarea
                rows={3}
                value={editForm.address}
                onChange={(e) => setEditForm((f) => ({ ...f, address: e.target.value }))}
                className={inputClass}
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
                onClick={() => setEditModalOpen(false)}
                className="min-h-[42px] rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={modalBusy}
                className="min-h-[42px] rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
              >
                {modalBusy ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </form>
        </div>
      </AccessibleModal>

      {/* Organization Suspend / Reactivate Reason Modal */}
      <AccessibleModal
        open={statusModalAction !== null}
        busy={modalBusy}
        onClose={() => setStatusModalAction(null)}
        ariaLabel={
          statusModalAction === 'suspend'
            ? 'Suspend organization'
            : statusModalAction === 'convertPilot'
              ? 'Convert pilot organization to customer'
              : 'Reactivate organization'
        }
        className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      >
        <div className="w-full max-w-md rounded-t-2xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            {statusModalAction === 'suspend'
              ? `Suspend ${org.name}?`
              : statusModalAction === 'convertPilot'
                ? `Convert ${org.name} to customer?`
                : `Reactivate ${org.name}?`}
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {statusModalAction === 'convertPilot'
              ? 'Ends free pilot access, classifies this organization as CUSTOMER, starts a 30-day commercial trial, and allocates a Standard cohort.'
              : 'Provide an audited reason for this subscription status change.'}
          </p>
          <form onSubmit={submitOrganizationStatus} className="mt-4 space-y-3">
            <label className="block text-xs font-semibold">
              Reason
              <textarea
                required
                minLength={3}
                rows={3}
                placeholder="Enter administrative reason…"
                value={statusReason}
                onChange={(e) => setStatusReason(e.target.value)}
                className={inputClass}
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
                onClick={() => setStatusModalAction(null)}
                className="min-h-[42px] rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={modalBusy}
                className={`min-h-[42px] rounded-xl px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 ${
                  statusModalAction === 'suspend'
                    ? 'bg-red-700 hover:bg-red-800'
                    : 'bg-[#065F46] hover:bg-[#064E3B]'
                }`}
              >
                {modalBusy
                  ? 'Updating…'
                  : statusModalAction === 'suspend'
                    ? 'Confirm suspend'
                    : statusModalAction === 'convertPilot'
                      ? 'Confirm conversion'
                      : 'Confirm reactivate'}
              </button>
            </div>
          </form>
        </div>
      </AccessibleModal>

      {/* Owner Status Toggle Modal */}
      <AccessibleModal
        open={ownerModalTarget !== null}
        busy={modalBusy}
        onClose={() => setOwnerModalTarget(null)}
        ariaLabel="Update owner account status"
        className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      >
        <div className="w-full max-w-md rounded-t-2xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            {ownerModalTarget?.isActive ? 'Deactivate' : 'Activate'} {ownerModalTarget?.name}?
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Enter a reason for toggling this owner&apos;s access.
          </p>
          <form onSubmit={submitOwnerStatus} className="mt-4 space-y-3">
            <label className="block text-xs font-semibold">
              Reason
              <textarea
                required
                minLength={2}
                rows={3}
                value={ownerReason}
                onChange={(e) => setOwnerReason(e.target.value)}
                className={inputClass}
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
                onClick={() => setOwnerModalTarget(null)}
                className="min-h-[42px] rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={modalBusy}
                className="min-h-[42px] rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
              >
                {modalBusy ? 'Updating…' : 'Confirm status'}
              </button>
            </div>
          </form>
        </div>
      </AccessibleModal>
    </div>
  );
}

interface PlatformAdminPageProps {
  initialSection?: PlatformAdminSection;
}

function OrganizationOnboardingSection() {
  const { showToast } = useToast();
  const [form, setForm] = useState({
    organizationName: '',
    ownerName: '',
    ownerEmail: '',
    ownerPhone: '',
    pilotEntitlement: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    organization: {
      name: string;
      slug: string;
      subscriptionStatus: string;
      trialEndsAt: string | null;
      pilotEntitlement: boolean;
    };
    message: string;
    invitationUrl?: string;
  } | null>(null);
  const [directory, setDirectory] = useState<{
    organizations: Array<{
      id: number;
      name: string;
      planTier: string;
      subscriptionStatus: string;
      commercialClassification?: string;
      pilotEntitlement?: boolean;
      createdAt: string;
      ownerNames: string[];
      ownerEmails: string[];
      propertyCount: number;
      bedCount: number;
      occupiedBedCount: number;
      activeTenantCount: number;
    }>;
    total: number;
  } | null>(null);
  const [directorySearch, setDirectorySearch] = useState('');
  const [directoryStatus, setDirectoryStatus] = useState('');
  const [directoryPlan, setDirectoryPlan] = useState('');
  const [directoryPage, setDirectoryPage] = useState(1);
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const [directoryLoading, setDirectoryLoading] = useState(true);
  const [selectedOrganizationId, setSelectedOrganizationId] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setDirectoryLoading(true);
      try {
        const query = new URLSearchParams({ search: directorySearch });
        query.set('page', String(directoryPage));
        query.set('limit', '25');
        if (directoryStatus) query.set('status', directoryStatus);
        if (directoryPlan) query.set('plan', directoryPlan);
        const response = await apiFetch<{
          organizations: NonNullable<typeof directory>['organizations'];
          total: number;
        }>(`/api/platform/organizations?${query.toString()}`);
        if (!cancelled) {
          setDirectory(response);
          setDirectoryError(null);
        }
      } catch (requestError) {
        if (!cancelled) {
          setDirectoryError(
            requestError instanceof Error ? requestError.message : 'Directory unavailable.'
          );
        }
      } finally {
        if (!cancelled) setDirectoryLoading(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [directorySearch, directoryStatus, directoryPlan, directoryPage, result]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const response = await apiFetch<typeof result>('/api/platform/organizations', {
        method: 'POST',
        body: JSON.stringify({
          organizationName: form.organizationName,
          ownerName: form.ownerName,
          ownerEmail: form.ownerEmail,
          ...(form.ownerPhone ? { ownerPhone: form.ownerPhone } : {}),
          pilotEntitlement: form.pilotEntitlement,
        }),
      });
      setResult(response);
      showToast(response?.message || 'Organization created and Owner invitation issued.');
      setForm({
        organizationName: '',
        ownerName: '',
        ownerEmail: '',
        ownerPhone: '',
        pilotEntitlement: false,
      });
    } catch (requestError) {
      const message =
        requestError instanceof Error ? requestError.message : 'Organization could not be created.';
      setError(message);
      showToast(message, 'error');
    } finally {
      setBusy(false);
    }
  };

  if (selectedOrganizationId !== null) {
    return (
      <OrganizationDetailsView
        organizationId={selectedOrganizationId}
        onBack={() => setSelectedOrganizationId(null)}
      />
    );
  }

  return (
    <div className="space-y-6">
      <section className="pg-card-static p-4 sm:p-5">
        <div className="flex flex-col gap-3 border-b border-slate-200/80 pb-4 lg:flex-row lg:items-end lg:justify-between dark:border-slate-800">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Organizations
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {directory?.total ?? 0} customer organizations
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center">
            <div className="relative min-w-0 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                aria-label="Search organizations and owners"
                placeholder="Search name, owner, email..."
                value={directorySearch}
                onChange={(e) => {
                  setDirectorySearch(e.target.value);
                  setDirectoryPage(1);
                }}
                className={`${inputClass} mt-0 pl-9`}
              />
            </div>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
              <Select
                aria-label="Filter by subscription status"
                value={directoryStatus}
                onChange={(e) => {
                  setDirectoryStatus(e.target.value);
                  setDirectoryPage(1);
                }}
                className={`${inputClass} mt-0 sm:w-40`}
              >
                <option value="">All statuses</option>
                {['TRIALING', 'PILOT', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED'].map(
                  (v) => (
                    <option key={v}>{v}</option>
                  )
                )}
              </Select>
              <Select
                aria-label="Filter by plan"
                value={directoryPlan}
                onChange={(e) => {
                  setDirectoryPlan(e.target.value);
                  setDirectoryPage(1);
                }}
                className={`${inputClass} mt-0 sm:w-36`}
              >
                <option value="">All plans</option>
                {['FREE', 'STARTER', 'GROWTH', 'ENTERPRISE'].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </Select>
            </div>
          </div>
        </div>

        {directoryError && (
          <p role="alert" className="mt-4 text-sm text-red-700 dark:text-red-400">
            {directoryError}
          </p>
        )}

        {directoryLoading ? (
          <div className="mt-4">
            <PageSkeleton variant="list" rows={5} label="Loading organizations" />
          </div>
        ) : (
          <>
            {/* Mobile Cards */}
            <div className="mt-4 space-y-3 md:hidden">
              {(directory?.organizations ?? []).map((org) => (
                <article
                  key={org.id}
                  className="rounded-xl border border-slate-200/90 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="truncate text-sm font-bold text-slate-900 dark:text-white">
                        {org.name}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">{org.planTier}</p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${statusBadgeClass(
                        org.subscriptionStatus
                      )}`}
                    >
                      {isPilotOrganization(org) ? 'PILOT · FREE' : org.subscriptionStatus}
                    </span>
                  </div>

                  <div className="mt-2.5 text-xs text-slate-600 dark:text-slate-300">
                    {org.ownerNames.length ? (
                      org.ownerNames.map((name, i) => (
                        <div key={name} className="min-w-0">
                          <span className="font-medium text-slate-800 dark:text-slate-200">
                            {name}
                          </span>
                          {org.ownerEmails[i] && (
                            <span className="block break-all text-slate-500">
                              {org.ownerEmails[i]}
                            </span>
                          )}
                        </div>
                      ))
                    ) : (
                      <span className="text-slate-500">No active owner</span>
                    )}
                  </div>

                  <dl className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-slate-200/70 bg-white p-2.5 text-xs dark:border-slate-800 dark:bg-slate-900">
                    <div>
                      <dt className="text-slate-500">Hostels</dt>
                      <dd className="font-mono font-semibold tabular-nums">{org.propertyCount}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Beds</dt>
                      <dd className="font-mono font-semibold tabular-nums">
                        {org.occupiedBedCount}/{org.bedCount}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Tenants</dt>
                      <dd className="font-mono font-semibold tabular-nums">
                        {org.activeTenantCount}
                      </dd>
                    </div>
                  </dl>

                  <button
                    type="button"
                    onClick={() => setSelectedOrganizationId(org.id)}
                    className="mt-3 inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>View details</span>
                  </button>
                </article>
              ))}
              {!directory?.organizations.length && (
                <p className="py-8 text-center text-sm text-slate-500">
                  No organizations match these filters.
                </p>
              )}
            </div>

            {/* Desktop Table */}
            <div className="mt-4 hidden overflow-x-auto md:block">
              <table className="w-full min-w-[820px] text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase text-slate-500 dark:border-slate-800">
                    <th className="p-3">Organization</th>
                    <th className="p-3">Owner</th>
                    <th className="p-3">Subscription</th>
                    <th className="p-3">Properties</th>
                    <th className="p-3">Beds</th>
                    <th className="p-3">Tenants</th>
                    <th className="p-3 text-right">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {(directory?.organizations ?? []).map((org) => (
                    <tr
                      key={org.id}
                      className="border-b border-slate-100 hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/30"
                    >
                      <td className="p-3 font-medium">
                        {org.name}
                        <div className="text-xs text-slate-500">{org.planTier}</div>
                      </td>
                      <td className="p-3">
                        {org.ownerNames.length ? (
                          org.ownerNames.map((name, i) => (
                            <div key={name}>
                              {name}
                              <div className="text-xs text-slate-500">{org.ownerEmails[i]}</div>
                            </div>
                          ))
                        ) : (
                          <span className="text-slate-500">No active owner</span>
                        )}
                      </td>
                      <td className="p-3">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${statusBadgeClass(
                            org.subscriptionStatus
                          )}`}
                        >
                          {isPilotOrganization(org) ? 'PILOT · FREE' : org.subscriptionStatus}
                        </span>
                      </td>
                      <td className="p-3 font-mono tabular-nums">{org.propertyCount}</td>
                      <td className="p-3 font-mono tabular-nums">
                        {org.occupiedBedCount}/{org.bedCount} occupied
                      </td>
                      <td className="p-3 font-mono tabular-nums">{org.activeTenantCount}</td>
                      <td className="p-3 text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedOrganizationId(org.id)}
                          className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                        >
                          View
                        </button>
                      </td>
                    </tr>
                  ))}
                  {!directory?.organizations.length && (
                    <tr>
                      <td colSpan={7} className="p-8 text-center text-slate-500">
                        No organizations match these filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        {directory && (
          <div className="mt-4 flex flex-col gap-3 border-t border-slate-200/80 pt-3 text-sm sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
            <span className="text-xs text-slate-500 tabular-nums">
              Page {directoryPage} · {directory.total} organizations
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={directoryPage <= 1 || directoryLoading}
                onClick={() => setDirectoryPage((p) => p - 1)}
                className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold disabled:opacity-50 sm:flex-initial dark:border-slate-700"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                <span>Previous</span>
              </button>
              <button
                type="button"
                disabled={directoryPage * 25 >= directory.total || directoryLoading}
                onClick={() => setDirectoryPage((p) => p + 1)}
                className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold disabled:opacity-50 sm:flex-initial dark:border-slate-700"
              >
                <span>Next</span>
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </section>

      <div className="mx-auto max-w-2xl">
        <section className="pg-card-static p-4 sm:p-6">
          <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
            Provision new organization
          </h3>
          <p className="mt-1 mb-5 text-sm text-slate-600 dark:text-slate-300">
            Create an organization and send its Owner a single-use invitation. The Owner will set
            their password from the invitation email.
          </p>
          <form onSubmit={submit} className="space-y-4">
            <label className="block text-sm font-medium">
              Organization name
              <input
                required
                minLength={2}
                maxLength={120}
                value={form.organizationName}
                onChange={(event) => setForm({ ...form, organizationName: event.target.value })}
                className={inputClass}
              />
            </label>
            <label className="block text-sm font-medium">
              Owner name
              <input
                required
                minLength={2}
                maxLength={100}
                value={form.ownerName}
                onChange={(event) => setForm({ ...form, ownerName: event.target.value })}
                className={inputClass}
              />
            </label>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block text-sm font-medium">
                Owner email
                <input
                  required
                  type="email"
                  value={form.ownerEmail}
                  onChange={(event) => setForm({ ...form, ownerEmail: event.target.value })}
                  className={inputClass}
                />
              </label>
              <label className="block text-sm font-medium">
                Owner phone (optional)
                <input
                  type="tel"
                  value={form.ownerPhone}
                  onChange={(event) => setForm({ ...form, ownerPhone: event.target.value })}
                  className={inputClass}
                />
              </label>
            </div>
            <label className="flex items-start gap-3 rounded-xl border border-slate-200 p-3.5 text-sm dark:border-slate-700">
              <input
                type="checkbox"
                checked={form.pilotEntitlement}
                onChange={(event) => setForm({ ...form, pilotEntitlement: event.target.checked })}
                className="mt-1 h-4 w-4 accent-teal-700"
              />
              <span>
                <span className="block font-medium">Grant free pilot access</span>
                <span className="mt-0.5 block text-xs text-slate-500 dark:text-slate-400">
                  Otherwise, the organization receives a 30-day free trial.
                </span>
              </span>
            </label>
            {error && (
              <p
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300"
              >
                {error}
              </p>
            )}
            {result && (
              <div className="space-y-2 rounded-xl border border-teal-200 bg-teal-50 p-4 text-sm dark:border-teal-900 dark:bg-teal-950/30">
                <p className="font-semibold">{result.organization.name} created</p>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Access: {result.organization.subscriptionStatus.replace(/_/g, ' ')}
                  {result.organization.trialEndsAt
                    ? `; trial ends ${formatDateDDMMYYYY(result.organization.trialEndsAt)}`
                    : ''}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Organization slug: {result.organization.slug}
                </p>
                {result.invitationUrl ? (
                  <>
                    <p className="text-xs font-medium">
                      Development invitation link (email is not configured)
                    </p>
                    <div className="flex gap-2">
                      <input
                        readOnly
                        value={result.invitationUrl}
                        className={`${inputClass} mt-0`}
                        aria-label="Owner invitation link"
                      />
                      <button
                        type="button"
                        aria-label="Copy owner invitation link"
                        onClick={() => void navigator.clipboard.writeText(result.invitationUrl!)}
                        className="flex min-h-[40px] shrink-0 items-center justify-center rounded-xl border border-slate-200 px-3 dark:border-slate-700"
                      >
                        <Copy className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </>
                ) : (
                  <p>{result.message}</p>
                )}
              </div>
            )}
            <button
              type="submit"
              disabled={busy}
              className="pg-btn-primary min-h-[44px] w-full px-4 py-2.5 text-sm sm:w-auto"
            >
              {busy ? 'Creating organization...' : 'Create organization and invite Owner'}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}

export function PlatformAdminPage({ initialSection }: PlatformAdminPageProps) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { versionId } = useParams<{ versionId?: string }>();
  const [hasUnsavedDraftChanges, setHasUnsavedDraftChanges] = useState(false);
  const [pendingSection, setPendingSection] = useState<PlatformAdminSection | null>(null);
  const [catalogResetKey, setCatalogResetKey] = useState(0);

  const tabParam = searchParams.get('tab');
  const activeSection: PlatformAdminSection =
    initialSection === 'directoryHostels' || tabParam === 'directoryHostels'
      ? 'directoryHostels'
      : initialSection === 'pricing' || tabParam === 'pricing'
        ? 'pricing'
      : initialSection === 'coupons' || tabParam === 'coupons'
        ? 'coupons'
        : initialSection === 'leads' || tabParam === 'leads'
          ? 'leads'
          : initialSection === 'overview' || tabParam === 'overview'
            ? 'overview'
            : initialSection === 'audit' || tabParam === 'audit'
              ? 'audit'
              : initialSection === 'invitations' || tabParam === 'invitations'
                ? 'invitations'
                : initialSection === 'notificationPricing' || tabParam === 'notificationPricing'
                  ? 'notificationPricing'
                  : initialSection === 'integrations' || tabParam === 'integrations'
                    ? 'integrations'
                    : initialSection === 'about' || tabParam === 'about'
                      ? 'about'
                      : 'organizations';

  const handleBeforeNavigateSection = (nextSection: PlatformAdminSection) => {
    if (hasUnsavedDraftChanges) {
      setPendingSection(nextSection);
      return false;
    }
    if (nextSection === 'pricing' && activeSection === 'pricing') {
      setCatalogResetKey((prev) => prev + 1);
    }
    return true;
  };

  return (
    <PlatformAdminLayout
      activeSection={activeSection}
      title={
        activeSection === 'directoryHostels'
          ? 'Area Directory Hostels'
          : activeSection === 'pricing'
            ? 'Pricing catalog'
          : activeSection === 'coupons'
            ? 'Coupons & promo codes'
            : activeSection === 'leads'
              ? 'Demo requests'
              : activeSection === 'overview'
                ? 'Business overview'
                : activeSection === 'audit'
                  ? 'Audit history'
                  : activeSection === 'invitations'
                    ? 'Owner invitations'
                    : activeSection === 'notificationPricing'
                      ? 'Notification pricing'
                      : activeSection === 'integrations'
                        ? 'Integrations health'
                        : activeSection === 'about'
                          ? 'About PGMantra'
                          : 'Organizations'
      }
      subtitle={
        activeSection === 'directoryHostels'
          ? 'List local area hostels immediately, control visibility, and hand over ownership via email activation links.'
          : activeSection === 'pricing'
            ? 'Manage Launch and Standard pricing drafts, previews, and step-up OTP publications.'
          : activeSection === 'coupons'
            ? 'Create, activate, retire, and assign promotional or organization coupons.'
            : activeSection === 'leads'
              ? 'Review customer requests, track follow-up, and convert approved leads.'
              : activeSection === 'overview'
                ? 'Track customer, subscription, collections, notification and demo lead metrics.'
                : activeSection === 'audit'
                  ? 'Review searchable, redacted records of platform and organization operations.'
                  : activeSection === 'invitations'
                    ? 'Track activation and manage replacement or revocation of owner invitations.'
                    : activeSection === 'notificationPricing'
                      ? 'Configure versioned provider costs, customer charges, allowances and funding.'
                      : activeSection === 'integrations'
                        ? 'Verify Resend Email, Meta WhatsApp Cloud API, and Razorpay health and run diagnostic tests.'
                        : activeSection === 'about'
                          ? 'Review the live feature scope and product overview communicated to owners and tenants.'
                          : 'Manage the organization directory and provision new hostel organizations.'
      }
      onBeforeNavigateSection={handleBeforeNavigateSection}
    >
      {activeSection === 'directoryHostels' ? (
        <PlatformDirectoryHostelsWorkspace />
      ) : activeSection === 'pricing' ? (
        <PricingCatalogWorkspace
          routeVersionId={versionId ?? null}
          resetKey={catalogResetKey}
          onDirtyChange={setHasUnsavedDraftChanges}
        />
      ) : activeSection === 'coupons' ? (
        <PlatformCouponsWorkspace />
      ) : activeSection === 'leads' ? (
        <PlatformDemoLeadsWorkspace />
      ) : activeSection === 'overview' ? (
        <PlatformBusinessDashboard />
      ) : activeSection === 'audit' ? (
        <PlatformAuditWorkspace />
      ) : activeSection === 'invitations' ? (
        <PlatformInvitationsWorkspace />
      ) : activeSection === 'notificationPricing' ? (
        <div className="space-y-6">
          <PlatformNotificationPricingWorkspace />
          <PlatformNotificationCommerceWorkspace />
        </div>
      ) : activeSection === 'integrations' ? (
        <PlatformIntegrationsWorkspace />
      ) : activeSection === 'about' ? (
        <AboutPgMantraContent variant="admin" />
      ) : (
        <OrganizationOnboardingSection />
      )}

      <ConfirmDialog
        open={pendingSection !== null}
        destructive
        title="Discard unsaved pricing draft changes?"
        description="You have unsaved edits in the pricing draft editor. Switching sections will discard them."
        confirmLabel="Discard & switch"
        cancelLabel="Stay on pricing"
        onConfirm={() => {
          const target = pendingSection;
          setPendingSection(null);
          setHasUnsavedDraftChanges(false);
          if (target === 'organizations') {
            navigate('/platform-admin');
          } else if (target === 'directoryHostels') {
            navigate('/platform-admin/directory-hostels');
          } else if (target === 'pricing') {
            setCatalogResetKey((prev) => prev + 1);
            navigate('/platform-admin/pricing');
          } else if (target === 'coupons') {
            navigate('/platform-admin/coupons');
          } else if (target === 'overview') {
            navigate('/platform-admin/business');
          } else if (target === 'audit') {
            navigate('/platform-admin/audit');
          } else if (target === 'leads') {
            navigate('/platform-admin/leads');
          } else if (target === 'invitations') {
            navigate('/platform-admin/invitations');
          } else if (target === 'notificationPricing') {
            navigate('/platform-admin/notification-pricing');
          } else if (target === 'integrations') {
            navigate('/platform-admin/integrations');
          } else if (target === 'about') {
            navigate('/platform-admin/about');
          }
        }}
        onCancel={() => setPendingSection(null)}
      />
    </PlatformAdminLayout>
  );
}
