import { Select } from '../../components/ui/Select';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, CreditCard, Info, RefreshCw, Sparkles } from 'lucide-react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { useAuth } from '../../context/AuthContext';
import { formatDateDDMMYYYY, formatDateTimeIST } from '../../lib/format';
import { apiFetch } from '../../lib/api';
import { registerRazorpayPaymentFailure } from '../../lib/razorpayCheckout.ts';
import { isPilotOrganization } from '../../lib/subscriptionPolicy';

type Invoice = { id: number; invoiceNumber: string; billingPeriod: string; status: string; currency: string; periodStart: string; periodEnd: string; dueDate: string; totalPaise: string; paidPaise: string; issuedAt: string; lineItems: Array<{ description: string; quantity: number; amountPaise: string }> };
type Payment = { id: number; subscriptionInvoiceId: number; provider: string; providerOrderId: string | null; providerPaymentId: string | null; amountPaise: string; currency: string; status: string; attemptNumber: number; failureReason: string | null; createdAt: string; completedAt: string | null };
type BillingData = {
  organization?: null | {
    id: number;
    subscriptionStatus: string;
    commercialClassification: string;
    pilotEntitlement: boolean;
    isPilot: boolean;
    billingDisabledReason?: string | null;
    trialStartedAt?: string | null;
    trialEndsAt?: string | null;
  };
  subscription: null | { status: string; billingPeriod: string; renewalAt: string | null; trialStartedAt: string | null; trialEndsAt: string | null; trialDaysRemaining: number | null };
  invoices: Invoice[];
  payments: Payment[];
  refunds: Array<{ id: number; subscriptionInvoiceId: number; provider: string; providerRefundId: string | null; amountPaise: string; status: string; reason: string; createdAt: string; processedAt: string | null }>;
};
type Quote = { plan: 'STANDARD'; pricingRule: { ruleId: string; name: string; revision: number; effectiveDate: string }; confirmationStatus: 'CONFIRMED' | 'AWAITING_CONFIRMATION'; billingPeriod: string; propertyCount: number; billableBedCount: number; activeTenantCount: number; lineItems: Array<{ type: string; description: string; quantity: number; unitAmountPaise: string; amountPaise: string }>; subtotalPaise: string; discountPaise: string; taxPaise: string; totalPaise: string };
type RazorpayCheckout = { provider:'RAZORPAY';environment:'TEST'|'LIVE';feeBearerPolicy:'MERCHANT_BEARER'|'CUSTOMER_BEARER'|'DISABLED';keyId:string;orderId:string;amount:number;currency:'INR';checkoutScriptUrl:string };
declare global { interface Window { Razorpay?: new (options:Record<string,unknown>)=>{open():void;on(event:'payment.failed',handler:(response:unknown)=>void):void} } }

function formatPaise(value: string, currency = 'INR') {
  const amount = Number(value) / 100;
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amount);
}

function subscriptionStatusLabel(status: string | undefined): string {
  const labels: Record<string, string> = {
    PILOT: 'Pilot access', TRIALING: 'Free trial', ACTIVE: 'Active', PAST_DUE: 'Payment due',
    SUSPENDED: 'Suspended', EXPIRED: 'Expired', CANCELLED: 'Cancelled',
  };
  return status ? labels[status] ?? 'Status under review' : 'No subscription record';
}

function paymentStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    CREATED: 'Checkout started', PENDING: 'Payment confirmation pending', SUCCEEDED: 'Paid',
    FAILED: 'Payment failed', CANCELLED: 'Checkout cancelled', REFUNDED: 'Refunded',
  };
  return labels[status] ?? 'Payment status under review';
}

export function SubscriptionBillingPage() {
  const { organization, refreshSession } = useAuth();
  const [upgradingTier, setUpgradingTier] = useState(false);
  const [data, setData] = useState<BillingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyInvoice, setBusyInvoice] = useState<number | null>(null);
  const [reconcilingAttempt, setReconcilingAttempt] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [billingPeriod, setBillingPeriod] = useState('MONTHLY');
  const [couponInput, setCouponInput] = useState('');
  const [appliedCouponCode, setAppliedCouponCode] = useState('');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [receiptInvoice, setReceiptInvoice] = useState<Invoice | null>(null);
  const checkoutKeys = useRef(new Map<number, string>());

  const refresh = useCallback(async () => {
    try {
      const result = await apiFetch<BillingData>('/api/subscription-billing');
      setData(result);
      for (const [invoiceId] of checkoutKeys.current) {
        const latest = result.payments.filter(payment => payment.subscriptionInvoiceId === invoiceId)
          .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())[0];
        if (latest && ['FAILED', 'SUCCEEDED', 'REFUNDED', 'CANCELLED'].includes(latest.status)) checkoutKeys.current.delete(invoiceId);
      }
      setError('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Subscription billing could not be loaded.');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const isPilotTester = data?.organization
    ? data.organization.isPilot || isPilotOrganization(data.organization)
    : isPilotOrganization(organization);

  useEffect(() => {
    if (loading || isPilotTester) {
      setQuote(null);
      setQuoteLoading(false);
      return;
    }
    let cancelled = false;
    setQuoteLoading(true);
    const params = new URLSearchParams({ billingPeriod });
    if (appliedCouponCode) params.set('couponCode', appliedCouponCode);
    apiFetch<Quote>(`/api/subscription-billing/quote?${params}`)
      .then((result) => { if (!cancelled) { setQuote(result); setError(''); } })
      .catch((caught) => { if (!cancelled) { setQuote(null); setError(caught instanceof Error ? caught.message : 'Subscription price could not be loaded.'); } })
      .finally(() => { if (!cancelled) setQuoteLoading(false); });
    return () => { cancelled = true; };
  }, [billingPeriod, appliedCouponCode, loading, isPilotTester]);

  const createInvoice = async () => {
    setCreatingInvoice(true);
    setNotice('');
    try {
      const result = await apiFetch<{ invoice: { invoiceNumber: string }; idempotentReplay: boolean }>('/api/subscription-billing/invoices', {
        method: 'POST', body: JSON.stringify({ billingPeriod, ...(appliedCouponCode ? { couponCode: appliedCouponCode } : {}) }),
      });
      setNotice(result.idempotentReplay
        ? `Invoice ${result.invoice.invoiceNumber} is ready. Review the saved invoice total below before paying.`
        : `Invoice ${result.invoice.invoiceNumber} created. Review the saved invoice total below before paying.`);
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Subscription invoice could not be created.');
    } finally { setCreatingInvoice(false); }
  };

  const startCheckout = async (invoice: Invoice) => {
    setBusyInvoice(invoice.id);
    try {
      const idempotencyKey = checkoutKeys.current.get(invoice.id) ?? crypto.randomUUID();
      checkoutKeys.current.set(invoice.id, idempotencyKey);
      const result = await apiFetch<{ attempt:{id:number}; checkout: RazorpayCheckout }>(`/api/subscription-billing/invoices/${invoice.id}/checkout`, {
        method: 'POST', body: JSON.stringify({ idempotencyKey }),
      });
      const checkout = result.checkout;
      const scriptUrl = new URL(checkout.checkoutScriptUrl);
      const validMode=(checkout.environment==='TEST'&&checkout.keyId.startsWith('rzp_test_'))||(checkout.environment==='LIVE'&&checkout.keyId.startsWith('rzp_live_'));
      if (checkout.provider!=='RAZORPAY'||!validMode || scriptUrl.protocol !== 'https:' || scriptUrl.hostname !== 'checkout.razorpay.com') {
        throw new Error('Razorpay checkout configuration is invalid.');
      }
      await new Promise<void>((resolve, reject) => {
        let script = document.querySelector<HTMLScriptElement>('script[data-pgmantra-razorpay]');
        if (script && window.Razorpay) { resolve(); return; }
        if (!script) {
          script = document.createElement('script');
          script.src = scriptUrl.href;
          script.async = true;
          script.dataset.pgmantraRazorpay = 'true';
          script.onload = () => resolve();
          script.onerror = () => reject(new Error('Razorpay checkout could not be loaded.'));
          document.head.appendChild(script);
        }
      });
      if (!window.Razorpay) throw new Error('Razorpay checkout is unavailable.');
      let checkoutFinished=false;
      const checkoutInstance=new window.Razorpay({key:checkout.keyId,order_id:checkout.orderId,amount:checkout.amount,currency:checkout.currency,name:'PGMantra',description:`Subscription invoice ${invoice.invoiceNumber}`,handler:async(response:Record<string,string>)=>{
        checkoutFinished=true;
        try{await apiFetch(`/api/subscription-billing/attempts/${result.attempt.id}/confirm`,{method:'POST',body:JSON.stringify(response)});setNotice('Payment received. PGMantra is verifying the provider status before updating your subscription.');await refresh();}
        catch(caught){setError(caught instanceof Error?caught.message:'Payment remains pending server verification. Use Check payment status below.');await refresh();}
      },modal:{ondismiss:()=>{if(!checkoutFinished){void apiFetch(`/api/subscription-billing/attempts/${result.attempt.id}/cancel`,{method:'POST',body:JSON.stringify({reason:'Checkout dismissed before payment.'})}).catch(()=>null).finally(()=>void refresh());setNotice('Checkout closed before payment. You can retry whenever ready.');}}}});
      registerRazorpayPaymentFailure(checkoutInstance,()=>{checkoutFinished=true;void apiFetch(`/api/subscription-billing/attempts/${result.attempt.id}/cancel`,{method:'POST',body:JSON.stringify({reason:'Payment failed inside Razorpay checkout.'})}).catch(()=>null).finally(()=>void refresh());setError('Payment did not complete. Check attempt history or retry payment.');});
      checkoutInstance.open();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Checkout could not be started.');
    } finally { setBusyInvoice(null); }
  };

  const reconcileAttempt = async (attemptId: number) => {
    setReconcilingAttempt(attemptId);
    try {
      const result = await apiFetch<{ state: string; retryAt: string | null }>(`/api/subscription-billing/attempts/${attemptId}/reconcile`, { method: 'POST' });
      await refresh();
      if (result.state === 'UNKNOWN' || result.state === 'RETRY_BACKOFF' || result.state === 'RECONCILIATION_IN_PROGRESS') {
        setError(result.retryAt ? `Payment status is still unresolved. Check again after ${formatDateTimeIST(result.retryAt)}.` : 'Payment status is still unresolved. Keep this order open and check again shortly.');
      } else {
        setError('');
      }
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Payment status could not be reconciled.'); }
    finally { setReconcilingAttempt(null); }
  };

  const paymentsByInvoice = new Map<number, Payment[]>();
  for (const payment of data?.payments ?? []) {
    const list = paymentsByInvoice.get(payment.subscriptionInvoiceId) ?? [];
    list.push(payment); paymentsByInvoice.set(payment.subscriptionInvoiceId, list);
  }

  if (loading) {
    return (
      <DashboardLayout title="Subscription Billing" breadcrumb="Home / Subscription billing">
        <div className="mx-auto max-w-4xl space-y-4">
          <div className="h-32 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
          <div className="h-44 animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
        </div>
      </DashboardLayout>
    );
  }

  const handleUpgradeFromListing = async () => {
    if (upgradingTier) return;
    setUpgradingTier(true);
    setError('');
    try {
      const res = await apiFetch<{ message?: string }>('/api/account/upgrade-to-software', {
        method: 'POST',
      });
      setNotice(
        res.message ||
          'Upgraded to Listing + Software! Your hostel listing stays free and software tools are unlocked.'
      );
      await Promise.all([refreshSession(), refresh()]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Upgrade failed. Please try again.');
    } finally {
      setUpgradingTier(false);
    }
  };

  if (organization?.accountTier === 'LISTING_ONLY') {
    return (
      <DashboardLayout title="Subscription Billing" breadcrumb="Home / Subscription billing">
        <div className="mx-auto max-w-3xl space-y-6">
          <div className="pg-card-static p-6 sm:p-8">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-cyan-500/15 px-3 py-1 text-xs font-bold text-cyan-800 dark:text-cyan-300">
              <Sparkles className="h-3.5 w-3.5" /> Listing-Only Plan Active
            </span>
            <h2 className="mt-3 font-display text-2xl font-bold text-slate-900 dark:text-white">
              Upgrade to Listing + Software &amp; Keep Your Hostel Listing Free
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              With Listing + Software, your hostel directory listing is included completely free while unlocking the full bed map, student portal, verified badges on search cards, and automated WhatsApp rent reminders &amp; receipts (30-Day Free Trial, then ₹50/hostel + ₹1/occupied bed/month).
            </p>
            <ul className="mt-4 grid gap-2 text-xs font-medium text-slate-700 sm:grid-cols-2 dark:text-slate-200">
              <li className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-[#10B981]" /> Free Hostel Directory Listing &amp; Leads</li>
              <li className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-[#10B981]" /> Automated WhatsApp Alerts (150 free/mo)</li>
              <li className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-[#10B981]" /> Digital UPI Proof &amp; Instant Receipts</li>
              <li className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-[#10B981]" /> Verified Software Badges on Near-Me Search</li>
            </ul>
            {error && <p role="alert" className="mt-4 text-xs font-medium text-rose-600 dark:text-rose-400">{error}</p>}
            {notice && <p role="status" className="mt-4 text-xs font-medium text-emerald-700 dark:text-emerald-300">{notice}</p>}
            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                disabled={upgradingTier}
                onClick={() => void handleUpgradeFromListing()}
                className="pg-btn-primary min-h-[46px] px-5 py-2.5 text-sm"
              >
                <span>{upgradingTier ? 'Activating Software…' : 'Unlock Listing + Software (30-Day Free Trial)'}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
              <Link to="/dashboard/properties" className="pg-btn-secondary min-h-[46px] px-4 py-2.5 text-sm">
                Manage My Listing
              </Link>
            </div>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  if (isPilotTester) {
    return (
      <DashboardLayout title="Subscription Billing" breadcrumb="Home / Subscription billing">
        <div className="mx-auto max-w-4xl space-y-6">
          <section className="rounded-2xl border border-emerald-200/90 bg-gradient-to-br from-emerald-50/90 via-white to-white p-6 sm:p-8 dark:border-emerald-900/60 dark:from-emerald-950/30 dark:via-slate-900 dark:to-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-white px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-800 dark:bg-slate-950 dark:text-emerald-300">
                <Sparkles className="h-3.5 w-3.5" />
                <span>Free Pilot Access Active</span>
              </div>
              <button
                type="button"
                onClick={() => void refresh()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                aria-label="Refresh subscription status"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Refresh</span>
              </button>
            </div>

            <h2 className="mt-4 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl dark:text-white">
              Subscription Billing is Coming Soon
            </h2>
            <p className="mt-2.5 max-w-2xl text-sm leading-relaxed text-slate-700 sm:text-base dark:text-slate-300">
              You&apos;re currently a PGMantra Pilot Tester. Enjoy free access while we test and improve the platform.
            </p>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600 dark:text-slate-400">
              Subscription plans and online payments will be introduced in a future release. We&apos;ll notify you when they become available.
            </p>

            <div className="mt-6 grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-slate-200/90 bg-white p-4 dark:border-slate-800 dark:bg-slate-950/70">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Pilot Status</p>
                <p className="mt-1 font-display text-base font-bold text-[#065F46] dark:text-emerald-300">
                  You&apos;re an Early Pilot Tester
                </p>
              </div>
              <div className="rounded-xl border border-slate-200/90 bg-white p-4 dark:border-slate-800 dark:bg-slate-950/70">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Platform Subscription Fee</p>
                <p className="mt-1 font-display text-base font-bold text-slate-900 dark:text-white">
                  ₹0 during pilot
                </p>
              </div>
              <div className="rounded-xl border border-slate-200/90 bg-white p-4 dark:border-slate-800 dark:bg-slate-950/70">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Payment Setup</p>
                <p className="mt-1 font-display text-base font-bold text-slate-900 dark:text-white">
                  Not required right now
                </p>
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
            <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              What&apos;s included in your pilot access
            </h3>
            <ul className="mt-3 grid gap-2.5 text-sm text-slate-600 sm:grid-cols-2 dark:text-slate-300">
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>Full access to hostels, rooms, beds, tenant records, and Digital Logbook.</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>Complete hostel rent billing, Cash/UPI payment recording, balances, and PDF receipts.</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>Expense tracking, complaints, announcements, and Tenant Portal access.</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>Your feedback helps us build a better product before paid plans roll out.</span>
              </li>
            </ul>
            <div className="mt-5 flex flex-wrap gap-3 border-t border-slate-100 pt-4 dark:border-slate-800">
              <Link
                to="/dashboard/billing"
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B]"
              >
                <span>Open Tenant Rent &amp; Payments</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <Link
                to="/dashboard/about"
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Info className="h-3.5 w-3.5" />
                <span>About PGMantra</span>
              </Link>
            </div>
          </section>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout title="Subscription Billing" breadcrumb="Home / Subscription billing">
      <div className="mx-auto max-w-5xl space-y-6">
        {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">{error}</div>}
        {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">{notice}</div>}
        <section className="pg-card-static p-5">
          <div className="flex items-center justify-between gap-4">
            <div><p className="text-sm text-slate-500">Current subscription</p><h2 className="font-display mt-1 text-xl font-semibold text-slate-900 dark:text-white">{data?.subscription ? `Standard · ${data.subscription.billingPeriod}` : 'Standard subscription'}</h2><p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Status: {subscriptionStatusLabel(data?.subscription?.status)}{data?.subscription?.renewalAt ? ` · Renews ${formatDateDDMMYYYY(data.subscription.renewalAt)}` : ''}</p>{data?.subscription?.status === 'TRIALING' && data.subscription.trialEndsAt && <p className={`mt-2 text-sm ${data.subscription.trialDaysRemaining !== null && data.subscription.trialDaysRemaining <= 7 ? 'font-medium text-amber-700 dark:text-amber-300' : 'text-slate-600 dark:text-slate-300'}`}>Free trial: {data.subscription.trialDaysRemaining} {data.subscription.trialDaysRemaining === 1 ? 'day' : 'days'} remaining · Ends {formatDateDDMMYYYY(data.subscription.trialEndsAt)}{data.subscription.trialDaysRemaining !== null && data.subscription.trialDaysRemaining <= 7 ? '. Create your subscription invoice before the trial ends.' : ''}</p>}<p className="mt-2 text-sm text-slate-500">{data?.subscription?.status === 'ACTIVE' ? 'Your paid subscription is active until its renewal date.' : data?.subscription?.status === 'PAST_DUE' ? 'Payment needs attention. Existing grace-period access follows your subscription terms.' : data?.subscription?.status === 'EXPIRED' || data?.subscription?.status === 'SUSPENDED' ? 'Paid access is not active. Complete a confirmed payment or contact your administrator to restore service.' : 'Payment status is confirmed by PGMantra after server-side provider verification.'}</p></div>
            <button type="button" onClick={() => void refresh()} className="pg-btn-secondary min-h-10 px-3 text-sm" aria-label="Refresh subscription billing"><RefreshCw className="h-4 w-4" /> Refresh</button>
          </div>
        </section>

        <section className="pg-card-static p-5" aria-labelledby="subscription-selection-title">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div><h2 id="subscription-selection-title" className="font-display text-lg font-semibold text-slate-900 dark:text-white">Choose billing period</h2><p className="mt-1 text-sm text-slate-600 dark:text-slate-300">PGMantra selects the pricing rule eligible for your organization. Your property and bed counts are read from your account.</p></div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="grid gap-1 text-sm font-medium"><label htmlFor="sub-billing-period">Billing period</label><Select id="sub-billing-period" aria-label="Billing period" value={billingPeriod} onChange={(event) => { setBillingPeriod(event.target.value); setNotice(''); }} className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-[#050A14]"><option value="MONTHLY">Monthly</option><option value="QUARTERLY">Quarterly</option><option value="ANNUAL">Annual</option></Select></div>
              <label className="grid gap-1 text-sm font-medium">Promo / coupon code
                <div className="flex gap-1.5">
                  <input value={couponInput} onChange={(e) => setCouponInput(e.target.value.toUpperCase())} placeholder="Optional code" maxLength={40} className="min-h-11 w-36 rounded-xl border border-slate-300 bg-white px-3 text-sm uppercase dark:border-slate-700 dark:bg-[#050A14]" />
                  <button type="button" onClick={() => setAppliedCouponCode(couponInput.trim().toUpperCase())} className="pg-btn-secondary min-h-11 px-3 text-xs">Apply</button>
                  {appliedCouponCode && <button type="button" onClick={() => { setCouponInput(''); setAppliedCouponCode(''); }} className="min-h-11 rounded-xl border border-slate-200 px-2.5 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-300">Clear</button>}
                </div>
              </label>
            </div>
          </div>
          {quoteLoading ? <p className="mt-5 text-sm text-slate-500">Calculating your applicable price…</p> : quote ? <>
            <div className="mt-4 rounded-xl bg-slate-50 p-4 text-sm dark:bg-[#050A14]"><p className="font-medium">Standard subscription · {quote.pricingRule.name} (revision {quote.pricingRule.revision})</p><p className="mt-1 text-slate-500">{quote.propertyCount} active {quote.propertyCount === 1 ? 'property' : 'properties'} · {quote.billableBedCount} occupied billable beds · {quote.activeTenantCount} active tenants</p></div>
            <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">{quote.lineItems.map((item, index) => <div key={`${item.type}-${index}`} className="flex justify-between gap-4 py-2 text-sm"><span>{item.description}{item.quantity > 1 ? ` · ${item.quantity}` : ''}</span><span className="font-mono font-medium tabular-nums">{formatPaise(item.amountPaise)}</span></div>)}</div>
            <dl className="ml-auto mt-3 max-w-sm space-y-2 border-t border-slate-200 pt-3 text-sm dark:border-slate-800"><div className="flex justify-between"><dt>Subtotal</dt><dd className="font-mono tabular-nums">{formatPaise(quote.subtotalPaise)}</dd></div>{Number(quote.discountPaise) > 0 && <div className="flex justify-between"><dt>Discount</dt><dd className="font-mono tabular-nums">−{formatPaise(quote.discountPaise)}</dd></div>}<div className="flex justify-between"><dt>Tax</dt><dd className="font-mono tabular-nums">{formatPaise(quote.taxPaise)}</dd></div><div className="flex justify-between text-base font-semibold"><dt>Total payable</dt><dd className="font-mono tabular-nums">{formatPaise(quote.totalPaise)}</dd></div></dl>
            {quote.confirmationStatus === 'AWAITING_CONFIRMATION' && <p role="status" className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">This price is awaiting platform confirmation, so an invoice cannot be created yet.</p>}
            {data?.invoices.some((invoice) => ['ISSUED', 'PARTIALLY_PAID', 'PAST_DUE'].includes(invoice.status)) && <p className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">An unpaid subscription invoice already exists. Resolve it before creating another invoice.</p>}
            <button type="button" onClick={() => void createInvoice()} disabled={creatingInvoice || quote.confirmationStatus !== 'CONFIRMED' || Boolean(data?.invoices.some((invoice) => ['ISSUED', 'PARTIALLY_PAID', 'PAST_DUE'].includes(invoice.status)))} className="pg-btn-primary mt-4 min-h-11 px-4 py-2 text-sm">{creatingInvoice ? 'Creating invoice…' : 'Create subscription invoice'}</button>
            <p className="mt-2 text-xs text-slate-500">The saved invoice is the checkout amount. Razorpay convenience fees are merchant-borne by default; PGMantra does not add a surcharge.</p>
          </> : !error && <p className="mt-4 text-sm text-slate-500">Pricing is not available for this organization yet.</p>}
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Subscription invoices</h2>
          {loading ? <p className="text-sm text-slate-500">Loading billing records…</p> : !data?.invoices.length ? <p className="rounded-xl border border-dashed border-slate-300 p-6 text-sm text-slate-500 dark:border-slate-700">No subscription invoices are available yet.</p> : data.invoices.map((invoice) => {
            const due = Math.max(0, Number(invoice.totalPaise) - Number(invoice.paidPaise));
            return <article key={invoice.id} className="pg-card-static p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div><p className="font-semibold text-slate-900 dark:text-white">{invoice.invoiceNumber}</p><p className="mt-1 text-sm text-slate-500">{invoice.billingPeriod} · Due {formatDateDDMMYYYY(invoice.dueDate)}</p><p className="mt-2 text-sm">{formatPaise(invoice.paidPaise, invoice.currency)} paid of {formatPaise(invoice.totalPaise, invoice.currency)} · {invoice.status === 'ISSUED' ? 'Awaiting payment' : invoice.status === 'PARTIALLY_PAID' ? 'Partially paid' : invoice.status === 'PAST_DUE' ? 'Payment overdue' : invoice.status}</p>{invoice.lineItems.map((item, index) => <p key={`${item.description}-${index}`} className="mt-1 text-xs text-slate-500">{item.description}: {formatPaise(item.amountPaise, invoice.currency)}</p>)}{Number(invoice.paidPaise) > 0 && <button type="button" onClick={() => setReceiptInvoice(invoice)} className="pg-btn-secondary mt-2 px-3 py-1.5 text-xs">View / print receipt</button>}</div>
                {due > 0 && !['VOID', 'REFUNDED'].includes(invoice.status) && (() => {
                  const unresolved = (paymentsByInvoice.get(invoice.id) ?? []).some((payment) => ['CREATED', 'PENDING'].includes(payment.status));
                  return <button type="button" disabled={busyInvoice === invoice.id || unresolved} onClick={() => void startCheckout(invoice)} className="pg-btn-primary min-h-11 px-4 py-2 text-sm"><CreditCard className="h-4 w-4" />{busyInvoice === invoice.id ? 'Starting…' : unresolved ? 'Check pending payment below' : 'Pay securely with Razorpay'}</button>;
                })()}
              </div>
              {(paymentsByInvoice.get(invoice.id) ?? []).length > 0 && <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800"><p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Payment history</p><ul className="space-y-2">{paymentsByInvoice.get(invoice.id)!.map((payment) => <li key={payment.id} className="flex flex-wrap justify-between gap-2 text-sm"><span>Attempt {payment.attemptNumber} · {payment.provider} · {paymentStatusLabel(payment.status)}{payment.providerPaymentId ? ` · Ref ${payment.providerPaymentId}` : ''}</span><span className="font-mono tabular-nums">{formatPaise(payment.amountPaise, payment.currency)} · {formatDateDDMMYYYY(payment.createdAt)}</span>{payment.failureReason && <span className="w-full text-rose-700 dark:text-rose-400">{payment.failureReason}</span>}{['CREATED', 'PENDING'].includes(payment.status) && <button type="button" disabled={reconcilingAttempt === payment.id} onClick={() => void reconcileAttempt(payment.id)} className="pg-btn-secondary px-2.5 py-1 text-xs disabled:opacity-50">{reconcilingAttempt === payment.id ? 'Checking…' : 'Check payment status'}</button>}</li>)}</ul></div>}
            </article>;
          })}
        </section>
        <section className="space-y-3">
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Refund history</h2>
          {!data?.refunds.length ? <p className="rounded-xl border border-dashed border-slate-300 p-5 text-sm text-slate-500 dark:border-slate-700">No subscription refunds recorded.</p> : <ul className="pg-card-static divide-y px-4 dark:divide-slate-800">{data.refunds.map(refund => <li key={refund.id} className="flex flex-wrap justify-between gap-2 py-3 text-sm"><span>{refund.provider} · {refund.status} · {refund.reason}{refund.providerRefundId ? ` · Ref ${refund.providerRefundId}` : ''}</span><span className="font-mono tabular-nums">{formatPaise(refund.amountPaise)} · {formatDateDDMMYYYY(refund.createdAt)}</span></li>)}</ul>}
        </section>
        <p className="text-xs text-slate-500">A checkout return never activates a subscription by itself. PGMantra confirms payment using Razorpay’s server-side status before updating billing.</p>
      </div>
      {receiptInvoice && <AccessibleModal open onClose={() => setReceiptInvoice(null)} ariaLabelledBy="receipt-title">
        <style>{`@media print { body * { visibility: hidden !important; } #pgm-subscription-receipt, #pgm-subscription-receipt * { visibility: visible !important; } #pgm-subscription-receipt { position: absolute; inset: 0; width: 100%; padding: 28px; background: white; color: #111827; } .receipt-actions { display: none !important; } }`}</style>
        <section id="pgm-subscription-receipt" className="mx-auto max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-t-3xl bg-white p-6 text-slate-900 shadow-2xl sm:rounded-2xl sm:p-7">
          <div className="receipt-actions mb-5 flex justify-end gap-2"><button type="button" onClick={() => window.print()} className="pg-btn-primary px-3.5 py-2 text-sm">Print receipt</button><button type="button" onClick={() => setReceiptInvoice(null)} className="pg-btn-secondary px-3.5 py-2 text-sm">Close</button></div>
          <h2 id="receipt-title" className="text-xl font-semibold">Subscription payment receipt</h2>
          <p className="mt-1 text-sm text-slate-600">Invoice {receiptInvoice.invoiceNumber} · {receiptInvoice.billingPeriod}</p>
          <dl className="mt-5 grid grid-cols-2 gap-3 border-y py-4 text-sm"><dt className="text-slate-500">Invoice total</dt><dd className="text-right font-medium">{formatPaise(receiptInvoice.totalPaise, receiptInvoice.currency)}</dd><dt className="text-slate-500">Confirmed amount paid</dt><dd className="text-right font-medium">{formatPaise(receiptInvoice.paidPaise, receiptInvoice.currency)}</dd><dt className="text-slate-500">Invoice status</dt><dd className="text-right font-medium">{receiptInvoice.status}</dd><dt className="text-slate-500">Issued</dt><dd className="text-right">{formatDateDDMMYYYY(receiptInvoice.issuedAt)}</dd></dl>
          <h3 className="mt-5 font-semibold">Payment references</h3>
          <ul className="mt-2 space-y-2 text-sm">{(paymentsByInvoice.get(receiptInvoice.id) ?? []).filter(payment => payment.status === 'SUCCEEDED' || payment.status === 'REFUNDED').map(payment => <li key={payment.id} className="flex justify-between gap-3 border-b py-2"><span>{payment.provider} · {payment.status}{payment.providerPaymentId ? ` · ${payment.providerPaymentId}` : ''}</span><span>{formatPaise(payment.amountPaise, payment.currency)}</span></li>)}</ul>
          <p className="mt-5 text-xs text-slate-500">This receipt reflects server-confirmed PGMantra subscription billing records. Tenant rent payments are accounted for separately.</p>
        </section>
      </AccessibleModal>}
    </DashboardLayout>
  );
}
