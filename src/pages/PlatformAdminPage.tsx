import { Select } from '../components/ui/Select';
import { FormEvent, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Copy } from 'lucide-react';
import {
  PlatformAdminLayout,
  type PlatformAdminSection,
} from '../components/platform/PlatformAdminLayout';
import { PricingCatalogWorkspace } from '../components/platform/pricing/PricingCatalogWorkspace';
import { PlatformDemoLeadsWorkspace } from '../components/platform/PlatformDemoLeadsWorkspace';
import { PlatformAuditWorkspace, PlatformBusinessDashboard } from '../components/platform/PlatformBusinessWorkspace';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { useToast } from '../context/ToastContext';
import { formatDateDDMMYYYY, formatDateTimeIST } from '../lib/format';
import { apiFetch } from '../lib/api';
import { PlatformInvitationsWorkspace } from '../components/platform/PlatformInvitationsWorkspace';
import { PlatformNotificationPricingWorkspace } from '../components/platform/PlatformNotificationPricingWorkspace';
import { PlatformNotificationCommerceWorkspace } from '../components/platform/PlatformNotificationCommerceWorkspace';
import { PlatformCouponsWorkspace } from '../components/platform/PlatformCouponsWorkspace';

const inputClass =
  'mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 focus:border-teal-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white';

function formatPaise(value: string): string {
  const paise = BigInt(value);
  const rupees = paise / 100n;
  const fraction = String(paise % 100n).padStart(2, '0');
  return `₹${new Intl.NumberFormat('en-IN').format(rupees)}.${fraction}`;
}

type OrganizationDetails = {
  organization: { id: number; name: string; slug: string; email: string; phone: string; address: string;
    createdAt: string; planTier: string; subscriptionStatus: string; trialStartedAt: string | null;
    trialEndsAt: string | null; renewalAt: string | null; graceEndsAt: string | null };
  owners: Array<{ id: number; name: string; email: string; phone: string | null; isActive: boolean; lastLoginAt: string | null }>;
  operations: { propertyCount: number; roomCount: number; bedCount: number; occupiedBedCount: number; vacantBedCount: number; activeTenantCount: number };
  subscription: null | { billingPeriod: string; activatedAt: string | null; pricingRuleId: string | null; pricingVersionId: string | null };
  pricing: null | { assignmentType: string; ruleId: string; ruleName: string; pricingModel: string; perBedPaise: string | null; fixedPlatformPaise: string | null; effectiveFrom: string; effectiveTo: string | null };
  couponAssignments: Array<{ name: string; isActive: boolean; createdAt: string }>;
  invoices: Array<{ invoiceNumber: string; status: string; totalPaise: string; paidPaise: string; currency: string; dueDate: string; issuedAt: string }>;
  paymentAttempts: Array<{ status: string; provider: string; amountPaise: string; createdAt: string; completedAt: string | null }>;
  subscriptionRefunds: Array<{ id: number; provider: string; providerRefundId: string | null; amountPaise: string; status: string; reason: string; createdAt: string; processedAt: string | null }>;
  notificationUsage: Array<{ channel: string; messages: number; providerCostPaise: string; customerChargePaise: string }>;
};

function OrganizationDetailsView({ organizationId, onBack }: { organizationId: number; onBack: () => void }) {
  const { showToast } = useToast();
  const [details, setDetails] = useState<OrganizationDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [reconcilingRefundId, setReconcilingRefundId] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    apiFetch<OrganizationDetails>(`/api/platform/organizations/${organizationId}`)
      .then(data => { if (!cancelled) { setDetails(data); setError(null); } })
      .catch(err => { if (!cancelled) setError(err instanceof Error ? err.message : 'Organization details are unavailable.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [organizationId, reload]);
  if (loading) return <div className="rounded-xl border bg-white p-8 text-center text-sm dark:bg-slate-900">Loading organization details…</div>;
  if (error || !details) return <section className="pg-card-static p-6"><button type="button" onClick={onBack} className="mb-4 text-sm font-semibold text-[#065F46] dark:text-emerald-400">← Back to organizations</button><p role="alert" className="text-sm text-red-700">{error ?? 'Organization not found.'}</p><button type="button" onClick={() => setReload(v => v + 1)} className="mt-3 rounded-lg border px-3 py-2 text-sm">Retry</button></section>;
  const { organization: org, operations: ops } = details;
  const card = 'pg-card-static p-5';
  const updateOrganization = async () => {
    const name = window.prompt('Organization name', org.name); if (name === null) return;
    const email = window.prompt('Billing/contact email', org.email); if (email === null) return;
    const phone = window.prompt('Contact phone', org.phone); if (phone === null) return;
    const address = window.prompt('Organization address', org.address); if (address === null) return;
    try { await apiFetch(`/api/platform/organizations/${organizationId}`, { method: 'PATCH', body: JSON.stringify({ name, email, phone, address }) }); showToast('Organization details updated.'); setReload(v => v + 1); }
    catch (e) { showToast(e instanceof Error ? e.message : 'Organization update failed.'); }
  };
  const changeOrganizationStatus = async (action: 'suspend' | 'reactivate') => {
    const reason = window.prompt(`Reason for ${action === 'suspend' ? 'suspending' : 'reactivating'} this organization`); if (!reason) return;
    try { await apiFetch(`/api/platform/organizations/${organizationId}/${action}`, { method: 'POST', body: JSON.stringify({ reason }) }); showToast(`Organization ${action === 'suspend' ? 'suspended' : 'reactivated'}.`); setReload(v => v + 1); }
    catch (e) { showToast(e instanceof Error ? e.message : 'Organization status update failed.'); }
  };
  const changeOwnerStatus = async (owner: OrganizationDetails['owners'][number]) => {
    const isActive = !owner.isActive; const reason = window.prompt(`Reason for ${isActive ? 'activating' : 'deactivating'} ${owner.name}`); if (!reason) return;
    try { await apiFetch(`/api/platform/organizations/${organizationId}/owners/${owner.id}`, { method: 'PATCH', body: JSON.stringify({ isActive, reason }) }); showToast(`Owner account ${isActive ? 'activated' : 'deactivated'}.`); setReload(v => v + 1); }
    catch (e) { showToast(e instanceof Error ? e.message : 'Owner status update failed.'); }
  };
  const reconcileRefund = async (refund: OrganizationDetails['subscriptionRefunds'][number]) => {
    if (!refund.providerRefundId) return;
    setReconcilingRefundId(refund.id);
    try {
      const result = await apiFetch<{ status: string; changed: boolean }>(`/api/platform/subscription-refunds/${encodeURIComponent(refund.providerRefundId)}/reconcile`, { method: 'POST' });
      showToast(result.changed ? `Refund status reconciled: ${result.status}.` : `Provider still reports ${result.status}.`);
      setReload(value => value + 1);
    } catch (error) { showToast(error instanceof Error ? error.message : 'Refund status could not be reconciled.'); }
    finally { setReconcilingRefundId(null); }
  };
  return <div className="space-y-5">
    <button type="button" onClick={onBack} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900">← Back to organizations</button>
    <section className={card}><div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-xl font-semibold">{org.name}</h2><p className="text-sm text-slate-500">{org.slug} · Created {formatDateDDMMYYYY(org.createdAt)}</p></div><div className="flex flex-wrap gap-2"><button type="button" onClick={() => void updateOrganization()} className="rounded-xl border px-3 py-2 text-sm">Edit details</button>{org.subscriptionStatus === 'SUSPENDED' ? <button type="button" onClick={() => void changeOrganizationStatus('reactivate')} className="rounded-xl bg-[#065F46] px-3 py-2 text-sm font-semibold text-white hover:bg-[#064E3B]">Reactivate</button> : <button type="button" onClick={() => void changeOrganizationStatus('suspend')} className="rounded-xl border border-red-300 px-3 py-2 text-sm text-red-700">Suspend</button>}</div></div><div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[['Subscription',org.subscriptionStatus],['Plan',org.planTier],['Email',org.email],['Phone',org.phone]].map(([label,value])=><div key={label} className="rounded-xl bg-[#FAFCFB] p-3 text-sm dark:bg-slate-800"><p className="text-xs text-slate-500">{label}</p><p className="mt-1 font-medium">{value}</p></div>)}</div><p className="mt-3 text-sm text-slate-600 dark:text-slate-300">{org.address}</p></section>
    <section className={card}><h3 className="font-semibold">Operations</h3><div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">{Object.entries({Properties:ops.propertyCount,Rooms:ops.roomCount,Beds:ops.bedCount,Occupied:ops.occupiedBedCount,Vacant:ops.vacantBedCount,'Active tenants':ops.activeTenantCount}).map(([k,v])=><div key={k} className="rounded-xl bg-[#FAFCFB] p-3 dark:bg-slate-800"><p className="text-xs text-slate-500">{k}</p><p className="font-mono text-lg font-semibold tabular-nums">{v}</p></div>)}</div></section>
    <div className="grid gap-5 lg:grid-cols-2"><section className={card}><h3 className="font-semibold">Owners</h3>{details.owners.length ? <ul className="mt-3 divide-y dark:divide-slate-800">{details.owners.map(owner=><li key={owner.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"><div><p className="font-medium">{owner.name} <span className="text-xs text-slate-500">{owner.isActive?'Active':'Inactive'}</span></p><p>{owner.email}{owner.phone?` · ${owner.phone}`:''}</p><p className="text-xs text-slate-500">Last login: {owner.lastLoginAt?formatDateTimeIST(owner.lastLoginAt):'Not available'}</p></div><button type="button" onClick={() => void changeOwnerStatus(owner)} className="rounded-xl border px-3 py-2 text-xs">{owner.isActive?'Deactivate':'Activate'} account</button></li>)}</ul>:<p className="mt-3 text-sm text-slate-500">No owner account is recorded.</p>}</section>
    <section className={card}><h3 className="font-semibold">Subscription & pricing</h3><p className="mt-3 text-sm">Billing: {details.subscription?.billingPeriod ?? 'Not assigned'} · Activated: {details.subscription?.activatedAt?formatDateDDMMYYYY(details.subscription.activatedAt):'—'}</p><p className="mt-1 text-sm">Trial: {org.trialStartedAt?formatDateDDMMYYYY(org.trialStartedAt):'—'} – {org.trialEndsAt?formatDateDDMMYYYY(org.trialEndsAt):'—'} · Renewal: {org.renewalAt?formatDateDDMMYYYY(org.renewalAt):'—'}</p>{details.pricing?<p className="mt-3 text-sm">{details.pricing.ruleName} · {details.pricing.assignmentType} · {details.pricing.pricingModel} · {formatPaise(details.pricing.perBedPaise ?? '0')}/bed · {formatPaise(details.pricing.fixedPlatformPaise ?? '0')} platform · Rule {details.pricing.ruleId}</p>:<p className="mt-3 text-sm text-slate-500">No organization-specific pricing assignment.</p>}</section></div>
    <div className="grid gap-5 lg:grid-cols-2"><section className={card}><h3 className="font-semibold">Coupon assignments</h3>{details.couponAssignments.length?<ul className="mt-3 space-y-2 text-sm">{details.couponAssignments.map((c,i)=><li key={`${c.name}-${i}`} className="flex justify-between"><span>{c.name}</span><span>{c.isActive?'Active':'Removed'}</span></li>)}</ul>:<p className="mt-3 text-sm text-slate-500">No coupon assignments recorded.</p>}</section>
    <section className={card}><h3 className="font-semibold">Notification usage</h3>{details.notificationUsage.length?<ul className="mt-3 space-y-2 text-sm">{details.notificationUsage.map(row=><li key={row.channel} className="flex justify-between"><span>{row.channel} · {row.messages} messages</span><span>{formatPaise(row.customerChargePaise)} charged</span></li>)}</ul>:<p className="mt-3 text-sm text-slate-500">No usage recorded.</p>}</section></div>
    <section className={card}><h3 className="font-semibold">Subscription invoices and payment status</h3>{details.invoices.length?<div className="mt-3 overflow-x-auto"><table className="w-full min-w-[620px] text-left text-sm"><thead><tr className="border-b text-xs text-slate-500"><th className="p-2">Invoice</th><th className="p-2">Status</th><th className="p-2">Total</th><th className="p-2">Paid</th><th className="p-2">Issued</th></tr></thead><tbody>{details.invoices.map(row=><tr key={row.invoiceNumber} className="border-b dark:border-slate-800"><td className="p-2">{row.invoiceNumber}</td><td className="p-2">{row.status}</td><td className="p-2">{formatPaise(row.totalPaise)}</td><td className="p-2">{formatPaise(row.paidPaise)}</td><td className="p-2">{formatDateDDMMYYYY(row.issuedAt)}</td></tr>)}</tbody></table></div>:<p className="mt-3 text-sm text-slate-500">No subscription invoices recorded.</p>}{details.paymentAttempts.length>0&&<ul className="mt-4 space-y-2 text-sm">{details.paymentAttempts.map((p,i)=><li key={`${p.createdAt}-${i}`}>{p.provider} · {p.status} · {formatPaise(p.amountPaise)} · {formatDateDDMMYYYY(p.createdAt)}</li>)}</ul>}{details.subscriptionRefunds.length>0&&<div className="mt-5 border-t pt-4 dark:border-slate-800"><h4 className="font-medium">Refunds and reconciliation</h4><ul className="mt-2 space-y-2 text-sm">{details.subscriptionRefunds.map(refund=><li key={refund.id} className="flex flex-wrap items-center justify-between gap-2"><span>{refund.provider} · {refund.status} · {formatPaise(refund.amountPaise)} · {formatDateDDMMYYYY(refund.createdAt)} · {refund.reason}</span>{refund.status==='PENDING'&&refund.providerRefundId&&refund.provider!=='MANUAL_ADMIN'&&<button type="button" disabled={reconcilingRefundId===refund.id} onClick={() => void reconcileRefund(refund)} className="rounded-md border px-2 py-1 text-xs disabled:opacity-50">{reconcilingRefundId===refund.id?'Checking…':'Check provider status'}</button>}</li>)}</ul></div>}</section>
  </div>;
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
  const [directory, setDirectory] = useState<{ organizations: Array<{
    id: number; name: string; planTier: string; subscriptionStatus: string; createdAt: string;
    ownerNames: string[]; ownerEmails: string[]; propertyCount: number; bedCount: number;
    occupiedBedCount: number; activeTenantCount: number;
  }>; total: number } | null>(null);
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
        const response = await apiFetch<{ organizations: NonNullable<typeof directory>['organizations']; total: number }>(
          `/api/platform/organizations?${query.toString()}`
        );
        if (!cancelled) { setDirectory(response); setDirectoryError(null); }
      } catch (requestError) {
        if (!cancelled) setDirectoryError(requestError instanceof Error ? requestError.message : 'Directory unavailable.');
      } finally { if (!cancelled) setDirectoryLoading(false); }
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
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

  if (selectedOrganizationId !== null) return <OrganizationDetailsView organizationId={selectedOrganizationId} onBack={() => setSelectedOrganizationId(null)} />;

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><h2 className="text-lg font-semibold">Organizations</h2><p className="text-sm text-slate-500">{directory?.total ?? 0} customer organizations</p></div>
          <input aria-label="Search organizations and owners" placeholder="Search name, owner, email or phone" value={directorySearch} onChange={e => {setDirectorySearch(e.target.value);setDirectoryPage(1);}} className={`${inputClass} mt-0 max-w-sm`} />
          <Select aria-label="Filter by subscription status" value={directoryStatus} onChange={e => {setDirectoryStatus(e.target.value);setDirectoryPage(1);}} className={`${inputClass} mt-0 w-auto`}>
            <option value="">All statuses</option>{['TRIALING','PILOT','ACTIVE','PAST_DUE','SUSPENDED','EXPIRED','CANCELLED'].map(v => <option key={v}>{v}</option>)}
          </Select>
          <Select aria-label="Filter by plan" value={directoryPlan} onChange={e => {setDirectoryPlan(e.target.value);setDirectoryPage(1);}} className={`${inputClass} mt-0 w-auto`}>
            <option value="">All plans</option>{['FREE','STARTER','GROWTH','ENTERPRISE'].map(v => <option key={v}>{v}</option>)}
          </Select>
        </div>
        {directoryError && <p role="alert" className="mt-4 text-sm text-red-700">{directoryError}</p>}
        {directoryLoading ? <p className="py-8 text-center text-sm text-slate-500">Loading organizations…</p> :
          <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[820px] text-left text-sm"><thead><tr className="border-b text-xs uppercase text-slate-500"><th className="p-3">Organization</th><th className="p-3">Owner</th><th className="p-3">Subscription</th><th className="p-3">Properties</th><th className="p-3">Beds</th><th className="p-3">Tenants</th><th className="p-3">Details</th></tr></thead><tbody>
            {(directory?.organizations ?? []).map(org => <tr key={org.id} className="border-b border-slate-100 dark:border-slate-800"><td className="p-3 font-medium">{org.name}<div className="text-xs text-slate-500">{org.planTier}</div></td><td className="p-3">{org.ownerNames.length ? org.ownerNames.map((name,i) => <div key={name}>{name}<div className="text-xs text-slate-500">{org.ownerEmails[i]}</div></div>) : <span className="text-slate-500">No active owner</span>}</td><td className="p-3">{org.subscriptionStatus}</td><td className="p-3 font-mono tabular-nums">{org.propertyCount}</td><td className="p-3 font-mono tabular-nums">{org.occupiedBedCount}/{org.bedCount} occupied</td><td className="p-3 font-mono tabular-nums">{org.activeTenantCount}</td><td className="p-3"><button type="button" onClick={() => setSelectedOrganizationId(org.id)} className="rounded-xl border px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800">View</button></td></tr>)}
            {!directory?.organizations.length && <tr><td colSpan={7} className="p-8 text-center text-slate-500">No organizations match these filters.</td></tr>}
          </tbody></table></div>}
        {directory && <div className="mt-3 flex items-center justify-between text-sm"><span className="text-slate-500">Page {directoryPage} · {directory.total} organizations</span><div className="flex gap-2"><button type="button" disabled={directoryPage<=1||directoryLoading} onClick={()=>setDirectoryPage(p=>p-1)} className="rounded-lg border px-3 py-1.5 disabled:opacity-50">Previous</button><button type="button" disabled={directoryPage*25>=directory.total||directoryLoading} onClick={()=>setDirectoryPage(p=>p+1)} className="rounded-lg border px-3 py-1.5 disabled:opacity-50">Next</button></div></div>}
      </section>
      <div className="mx-auto max-w-2xl">
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <p className="mb-5 text-sm text-slate-600 dark:text-slate-300">
          Create an organization and send its Owner a single-use invitation. The Owner will set their password from
          the invitation email.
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
          <label className="flex items-start gap-3 rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-700">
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
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
              {error}
            </p>
          )}
          {result && (
            <div className="space-y-2 rounded-lg border border-teal-200 bg-teal-50 p-4 text-sm dark:border-teal-900 dark:bg-teal-950/30">
              <p className="font-semibold">{result.organization.name} created</p>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Access: {result.organization.subscriptionStatus.replace(/_/g, ' ')}
                {result.organization.trialEndsAt
                  ? `; trial ends ${formatDateDDMMYYYY(result.organization.trialEndsAt)}`
                  : ''}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300">Organization slug: {result.organization.slug}</p>
              {result.invitationUrl ? (
                <>
                  <p className="text-xs font-medium">Development invitation link (email is not configured)</p>
                  <div className="flex gap-2">
                    <input readOnly value={result.invitationUrl} className={inputClass} aria-label="Owner invitation link" />
                    <button
                      type="button"
                      aria-label="Copy owner invitation link"
                      onClick={() => void navigator.clipboard.writeText(result.invitationUrl!)}
                      className="rounded-lg border border-slate-200 px-3 dark:border-slate-700"
                    >
                      <Copy className="h-4 w-4" />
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
            className="pg-btn-primary px-4 py-2.5 text-sm"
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
    initialSection === 'pricing' || tabParam === 'pricing' ? 'pricing' :
    initialSection === 'coupons' || tabParam === 'coupons' ? 'coupons' :
    initialSection === 'leads' || tabParam === 'leads' ? 'leads' :
    initialSection === 'overview' || tabParam === 'overview' ? 'overview' :
    initialSection === 'audit' || tabParam === 'audit' ? 'audit' :
    initialSection === 'invitations' || tabParam === 'invitations' ? 'invitations' :
    initialSection === 'notificationPricing' || tabParam === 'notificationPricing' ? 'notificationPricing' : 'organizations';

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
      title={activeSection === 'pricing' ? 'Pricing catalog' : activeSection === 'coupons' ? 'Coupons & promo codes' : activeSection === 'leads' ? 'Demo requests' : activeSection === 'overview' ? 'Business overview' : activeSection === 'audit' ? 'Audit history' : activeSection === 'invitations' ? 'Owner invitations' : activeSection === 'notificationPricing' ? 'Notification pricing' : 'Organizations'}
      subtitle={
        activeSection === 'pricing'
          ? 'Manage Launch and Standard pricing drafts, previews, and step-up OTP publications.'
          : activeSection === 'coupons' ? 'Create, activate, retire, and assign promotional or organization coupons.' : activeSection === 'leads' ? 'Review customer requests, track follow-up, and convert approved leads.' : activeSection === 'overview' ? 'Track customer, subscription, collections, notification and demo lead metrics.' : activeSection === 'audit' ? 'Review searchable, redacted records of platform and organization operations.' : activeSection === 'invitations' ? 'Track activation and manage replacement or revocation of owner invitations.' : activeSection === 'notificationPricing' ? 'Configure versioned provider costs, customer charges, allowances and funding.' : 'Manage the organization directory and provision new hostel organizations.'
      }
      onBeforeNavigateSection={handleBeforeNavigateSection}
    >
      {activeSection === 'pricing' ? (
        <PricingCatalogWorkspace
          routeVersionId={versionId ?? null}
          resetKey={catalogResetKey}
          onDirtyChange={setHasUnsavedDraftChanges}
        />
      ) : activeSection === 'coupons' ? <PlatformCouponsWorkspace /> :
      activeSection === 'leads' ? <PlatformDemoLeadsWorkspace /> :
      activeSection === 'overview' ? <PlatformBusinessDashboard /> :
      activeSection === 'audit' ? <PlatformAuditWorkspace /> :
      activeSection === 'invitations' ? <PlatformInvitationsWorkspace /> : (
      activeSection === 'notificationPricing' ? <div className="space-y-6"><PlatformNotificationPricingWorkspace /><PlatformNotificationCommerceWorkspace /></div> : (
        <OrganizationOnboardingSection />
      ))}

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
          }
        }}
        onCancel={() => setPendingSection(null)}
      />
    </PlatformAdminLayout>
  );
}
