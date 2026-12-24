import { Select } from '../../components/ui/Select';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Lock, Mail, MessageCircle, Phone, Sparkles, Unlock, UserPlus } from 'lucide-react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import { formatEnquiryStage } from '../../lib/dashboardHelpers';
import { formatDateIN, formatIndianPhone, isExternalMessagingDisabled } from '../../lib/format';
import type { LeadAccessReason, LeadMonetizationSummary } from '../../lib/leadMonetization';
import { registerRazorpayPaymentFailure } from '../../lib/razorpayCheckout';

interface EnquiryItem {
  id: number;
  propertyId: number;
  propertyName: string;
  name: string;
  phone: string | null;
  email: string | null;
  preferredRoomType: string;
  moveInDate: string | null;
  message: string;
  status: 'NEW_ENQUIRY' | 'CONTACTED' | 'APPROVED' | 'REJECTED' | 'CONVERTED_TO_STUDENT';
  notes: string;
  createdAt: string;
  isUnlocked?: boolean;
  isMasked?: boolean;
  accessReason?: LeadAccessReason;
}

interface LeadPackCheckoutMetadata {
  provider: 'RAZORPAY';
  environment: 'TEST' | 'LIVE';
  keyId: string;
  orderId: string;
  amount: number;
  currency: string;
  checkoutScriptUrl: string;
}

const STAGES: EnquiryItem['status'][] = [
  'NEW_ENQUIRY',
  'CONTACTED',
  'APPROVED',
  'CONVERTED_TO_STUDENT',
  'REJECTED',
];

export function LeadsPage() {
  const navigate = useNavigate();
  const { tHeading } = useLanguage();
  const { showToast } = useToast();
  const [enquiries, setEnquiries] = useState<EnquiryItem[]>([]);
  const [leadSummary, setLeadSummary] = useState<LeadMonetizationSummary | null>(null);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [draftNotes, setDraftNotes] = useState<Record<number, string>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
  const [unlockingId, setUnlockingId] = useState<number | null>(null);
  const [buyingPack, setBuyingPack] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const checkoutKeyRef = useRef<string | null>(null);

  const loadEnquiries = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await apiFetch<{
        enquiries: EnquiryItem[];
        leadMonetizationSummary?: LeadMonetizationSummary;
      }>('/api/enquiries');
      setEnquiries(res.enquiries);
      setLeadSummary(res.leadMonetizationSummary ?? null);
      const map: Record<number, string> = {};
      res.enquiries.forEach((e) => {
        map[e.id] = e.notes;
      });
      setDraftNotes(map);
    } catch (err: any) {
      const msg = err.message || 'Failed to load enquiries';
      setLoadError(msg);
      showToast(msg, 'error');
    }
  }, [showToast]);

  useEffect(() => {
    loadEnquiries();
  }, [loadEnquiries]);

  const stageCounts = useMemo(() => {
    const counts: Record<EnquiryItem['status'], number> = {
      NEW_ENQUIRY: 0,
      CONTACTED: 0,
      APPROVED: 0,
      CONVERTED_TO_STUDENT: 0,
      REJECTED: 0,
    };
    enquiries.forEach((e) => {
      counts[e.status] = (counts[e.status] || 0) + 1;
    });
    return counts;
  }, [enquiries]);

  const saveLeadUpdate = async (
    id: number,
    status: EnquiryItem['status'],
    notes: string,
    message = 'Enquiry updated'
  ) => {
    if (savingId === id) return;
    setSavingId(id);
    try {
      await apiFetch(`/api/enquiries/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, notes }),
      });
      showToast(message);
      await loadEnquiries();
    } catch (err: any) {
      showToast(err.message || 'Update failed', 'error');
    } finally {
      setSavingId(null);
    }
  };

  const handleUnlockLead = async (id: number) => {
    if (unlockingId === id) return;
    setUnlockingId(id);
    try {
      await apiFetch(`/api/enquiries/${id}/unlock`, { method: 'POST' });
      showToast('Student contact unlocked!');
      await loadEnquiries();
    } catch (err: any) {
      showToast(err.message || 'Could not unlock student contact.', 'error');
    } finally {
      setUnlockingId(null);
    }
  };

  const handleBuyLeadPack = async () => {
    if (buyingPack) return;
    setBuyingPack(true);
    try {
      const idempotencyKey = checkoutKeyRef.current ?? crypto.randomUUID();
      checkoutKeyRef.current = idempotencyKey;
      const result = await apiFetch<{
        packCredits: number;
        amountPaise: number;
        checkout: LeadPackCheckoutMetadata | null;
      }>('/api/enquiries/lead-pack/checkout', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({}),
      });
      const checkout = result.checkout;
      if (!checkout) {
        showToast('Checkout order created. Please try confirming or contact support.', 'error');
        return;
      }
      const scriptUrl = new URL(checkout.checkoutScriptUrl);
      const validMode =
        (checkout.environment === 'TEST' && checkout.keyId.startsWith('rzp_test_')) ||
        (checkout.environment === 'LIVE' && checkout.keyId.startsWith('rzp_live_'));
      if (
        checkout.provider !== 'RAZORPAY' ||
        !validMode ||
        scriptUrl.protocol !== 'https:' ||
        scriptUrl.hostname !== 'checkout.razorpay.com'
      ) {
        throw new Error('Razorpay checkout configuration is invalid.');
      }

      await new Promise<void>((resolve, reject) => {
        let script = document.querySelector<HTMLScriptElement>('script[data-pgmantra-razorpay]');
        if (script && window.Razorpay) {
          resolve();
          return;
        }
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

      if (!window.Razorpay) {
        throw new Error('Razorpay checkout is unavailable.');
      }

      let checkoutFinished = false;
      const packRupees = Math.round((result.amountPaise || 10000) / 100);
      const checkoutInstance = new window.Razorpay({
        key: checkout.keyId,
        order_id: checkout.orderId,
        amount: checkout.amount,
        currency: checkout.currency,
        name: 'PGMantra',
        description: `${result.packCredits}-Lead Unlock Pack (₹${packRupees})`,
        handler: async (response: Record<string, string>) => {
          checkoutFinished = true;
          try {
            const confirmed = await apiFetch<{ message?: string }>('/api/enquiries/lead-pack/confirm', {
              method: 'POST',
              body: JSON.stringify(response),
            });
            showToast(confirmed.message || `${result.packCredits} lead credits added!`);
            await loadEnquiries();
          } catch (caught) {
            showToast(
              caught instanceof Error ? caught.message : 'Payment confirmation is pending.',
              'error'
            );
          } finally {
            checkoutKeyRef.current = null;
          }
        },
        modal: {
          ondismiss: () => {
            if (!checkoutFinished) {
              showToast('Lead pack checkout was cancelled.', 'error');
            }
          },
        },
      });
      registerRazorpayPaymentFailure(checkoutInstance, () => {
        checkoutFinished = true;
        showToast('Razorpay payment failed. Please retry.', 'error');
      });
      checkoutKeyRef.current = null;
      checkoutInstance.open();
    } catch (err: any) {
      showToast(err.message || 'Lead pack checkout could not be started.', 'error');
    } finally {
      setBuyingPack(false);
    }
  };

  const buildWhatsAppLeadUrl = (lead: EnquiryItem) => {
    if (lead.isMasked || isExternalMessagingDisabled() || !lead.phone) return '';
    const cleanPhone = lead.phone.replace(/\D/g, '').slice(-10);
    if (!cleanPhone) return '';
    const text = `Hello ${lead.name}, thank you for enquiring about ${lead.propertyName}. Let us know when you would like to visit the hostel.`;
    return `https://wa.me/91${cleanPhone}?text=${encodeURIComponent(text)}`;
  };

  const visible = enquiries.filter((e) => statusFilter === 'ALL' || e.status === statusFilter);
  const packRupees = Math.round((leadSummary?.leadPackPricePaise ?? 10000) / 100);
  const perLeadRupees = Math.round((leadSummary?.perLeadPricePaise ?? 2000) / 100);

  return (
    <DashboardLayout
      title={tHeading('heading.pageEnquiries')}
      breadcrumb="Home / Room Enquiries"
      actions={
        <Select
          aria-label="Filter enquiries by stage"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="min-h-[40px] rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
        >
          <option value="ALL">All Stages ({enquiries.length})</option>
          {STAGES.map((st) => (
            <option key={st} value={st}>
              {formatEnquiryStage(st)} ({stageCounts[st]})
            </option>
          ))}
        </Select>
      }
    >
      <div className="space-y-6">
        {loadError && (
          <ErrorRetryCard
            title="Could not load room enquiries"
            message={loadError}
            onRetry={() => void loadEnquiries()}
          />
        )}

        {leadSummary && (
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-bold ${
                      !leadSummary.leadMonetizationEnabled || leadSummary.accountTier === 'LISTING_AND_SOFTWARE'
                        ? 'bg-emerald-500/15 text-[#065F46] dark:text-emerald-300'
                        : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                    }`}
                  >
                    {!leadSummary.leadMonetizationEnabled ? (
                      <>
                        <Unlock className="h-3.5 w-3.5" />
                        Free Launch Access — All Leads Unlocked
                      </>
                    ) : leadSummary.accountTier === 'LISTING_AND_SOFTWARE' ? (
                      <>
                        <Sparkles className="h-3.5 w-3.5" />
                        Unlimited Student Leads Included
                      </>
                    ) : (
                      <>
                        <Lock className="h-3.5 w-3.5" />
                        Monthly Lead Allowance: {leadSummary.freeLeadsRemainingThisMonth} of{' '}
                        {leadSummary.freeLeadsPerMonth} Free Left
                      </>
                    )}
                  </span>
                  {leadSummary.leadMonetizationEnabled && leadSummary.accountTier === 'LISTING_ONLY' && (
                    <span className="inline-flex items-center rounded-full bg-cyan-500/15 px-2.5 py-0.5 font-mono text-xs font-semibold text-cyan-800 dark:text-cyan-300">
                      Pack Credits: {leadSummary.paidLeadCreditsRemaining}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {!leadSummary.leadMonetizationEnabled
                    ? `Everything is free right now during launch. Standard plan after pilot: ${leadSummary.freeLeadsPerMonth} free leads/month for Listing-Only accounts, then ₹${packRupees} for ${leadSummary.leadPackCredits} leads (₹${perLeadRupees}/lead).`
                    : leadSummary.accountTier === 'LISTING_AND_SOFTWARE'
                      ? 'Your Listing + Software plan includes unlimited unmasked student enquiries at ₹0 per lead.'
                      : `First ${leadSummary.freeLeadsPerMonth} student enquiries each month are free. Extra contacts unlock with 1 credit (₹${packRupees} for ${leadSummary.leadPackCredits} leads = ₹${perLeadRupees}/lead) or free unlimited with Listing + Software.`}
                </p>
              </div>
              {leadSummary.accountTier === 'LISTING_ONLY' && (
                <div className="flex flex-wrap items-center gap-2">
                  {leadSummary.leadMonetizationEnabled && (
                    <button
                      type="button"
                      disabled={buyingPack}
                      onClick={() => void handleBuyLeadPack()}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
                    >
                      <Unlock className="h-3.5 w-3.5" />
                      <span>
                        {buyingPack
                          ? 'Starting Checkout…'
                          : `Buy ${leadSummary.leadPackCredits} Leads (₹${packRupees})`}
                      </span>
                    </button>
                  )}
                  <Link
                    to="/dashboard/subscription-billing"
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-emerald-600/40 bg-emerald-50/70 px-3.5 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-100 dark:border-emerald-700/60 dark:bg-emerald-950/40 dark:text-emerald-300"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Unlimited Leads via Software</span>
                  </Link>
                </div>
              )}
            </div>
          </div>
        )}

        {/* 5 Stage Count Cards */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {STAGES.map((stage) => {
            const active = statusFilter === stage;
            return (
              <button
                key={stage}
                type="button"
                onClick={() => setStatusFilter((prev) => (prev === stage ? 'ALL' : stage))}
                className={`rounded-xl border p-4 text-left transition-colors ${
                  active
                    ? 'border-teal-700 bg-emerald-50/40 dark:border-teal-500 dark:bg-teal-950/20'
                    : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900'
                }`}
              >
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {formatEnquiryStage(stage)}
                </p>
                <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                  {stageCounts[stage]}
                </p>
              </button>
            );
          })}
        </div>

        {visible.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
            No enquiries in this stage. Public hostel enquiries appear here automatically.
          </div>
        ) : (
          <div className="space-y-4">
            {visible.map((lead) => {
              const isSaving = savingId === lead.id;
              const isUnlocking = unlockingId === lead.id;
              const isMasked = Boolean(lead.isMasked);
              return (
                <div
                  key={lead.id}
                  className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-xs font-medium text-[#065F46] dark:text-emerald-400">
                          {lead.propertyName} · {lead.preferredRoomType} Sharing · Received {formatDateIN(lead.createdAt)}
                        </p>
                        {isMasked ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                            <Lock className="h-3 w-3" />
                            Contact Locked
                          </span>
                        ) : lead.accessReason === 'FREE_MONTHLY' ? (
                          <span className="inline-flex items-center rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-[#065F46] dark:text-emerald-300">
                            Free Monthly Lead
                          </span>
                        ) : lead.accessReason === 'PAID_UNLOCK' ? (
                          <span className="inline-flex items-center rounded-full bg-cyan-500/15 px-2 py-0.5 text-[11px] font-semibold text-cyan-800 dark:text-cyan-300">
                            Pack Unlocked
                          </span>
                        ) : null}
                      </div>
                      <h2 className="mt-1 font-display text-lg font-semibold text-slate-900 dark:text-white">
                        {lead.name}
                      </h2>
                      <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-xs text-slate-600 dark:text-slate-400">
                        {lead.phone && (
                          <span className="inline-flex items-center gap-1">
                            <Phone className="h-3.5 w-3.5" />
                            <span>{isMasked ? lead.phone : formatIndianPhone(lead.phone)}</span>
                          </span>
                        )}
                        {lead.email && (
                          <span className="inline-flex items-center gap-1">
                            <Mail className="h-3.5 w-3.5" />
                            <span>{lead.email}</span>
                          </span>
                        )}
                        {!lead.phone && !lead.email && <span>No contact provided</span>}
                        {lead.moveInDate && <span>· Target move-in: {formatDateIN(lead.moveInDate)}</span>}
                      </div>
                      {lead.message && (
                        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{lead.message}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {isMasked ? (
                        <>
                          {(leadSummary?.paidLeadCreditsRemaining ?? 0) > 0 ? (
                            <button
                              type="button"
                              disabled={isUnlocking}
                              onClick={() => void handleUnlockLead(lead.id)}
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#065F46] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
                            >
                              <Unlock className="h-3.5 w-3.5" />
                              <span>{isUnlocking ? 'Unlocking…' : 'Unlock Contact (1 Credit)'}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={buyingPack}
                              onClick={() => void handleBuyLeadPack()}
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
                            >
                              <Unlock className="h-3.5 w-3.5" />
                              <span>
                                {buyingPack
                                  ? 'Opening Checkout…'
                                  : `Unlock — Buy ${leadSummary?.leadPackCredits ?? 5} Leads for ₹${packRupees}`}
                              </span>
                            </button>
                          )}
                        </>
                      ) : (
                        lead.phone && (
                          <>
                            <a
                              href={`tel:${lead.phone}`}
                              aria-label={`Call ${lead.name}`}
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              <Phone className="h-3.5 w-3.5" />
                              <span>Call</span>
                            </a>
                            {!isExternalMessagingDisabled() && (
                              <a
                                href={buildWhatsAppLeadUrl(lead)}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={`WhatsApp ${lead.name}`}
                                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                              >
                                <MessageCircle className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
                                <span>WhatsApp</span>
                              </a>
                            )}
                          </>
                        )
                      )}
                      {!isMasked && lead.status !== 'CONVERTED_TO_STUDENT' && lead.status !== 'REJECTED' && (
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={() =>
                            navigate(
                              `/dashboard/tenants?new=1&enquiryId=${lead.id}&name=${encodeURIComponent(lead.name)}&phone=${encodeURIComponent(lead.phone || '')}&email=${encodeURIComponent(lead.email || '')}&propertyId=${lead.propertyId}`
                            )
                          }
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#065F46] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
                        >
                          <UserPlus className="h-3.5 w-3.5" />
                          <span>Approve &amp; Create Student</span>
                        </button>
                      )}
                      <Select
                        aria-label={`Pipeline stage for ${lead.name}`}
                        disabled={isSaving}
                        value={lead.status}
                        onChange={(e) =>
                          saveLeadUpdate(lead.id, e.target.value as any, draftNotes[lead.id] ?? lead.notes)
                        }
                        className="min-h-[38px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950"
                      >
                        {STAGES.map((st) => (
                          <option key={st} value={st}>
                            {formatEnquiryStage(st)}
                          </option>
                        ))}
                      </Select>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-col gap-2 border-t border-slate-100 pt-3 sm:flex-row dark:border-slate-800">
                    <input
                      value={draftNotes[lead.id] ?? ''}
                      onChange={(e) => setDraftNotes({ ...draftNotes, [lead.id]: e.target.value })}
                      placeholder="Add follow-up notes or visit time..."
                      className="min-h-[38px] flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() => saveLeadUpdate(lead.id, lead.status, draftNotes[lead.id] ?? '', 'Follow-up note saved')}
                      className="min-h-[38px] rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      {isSaving ? 'Saving...' : 'Save Note'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}

