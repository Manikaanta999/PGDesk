import { Select } from '../../components/ui/Select';
import { useEffect, useRef, useState } from 'react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import { EmptyState } from '../../components/ui/EmptyState';
import { PageSkeleton } from '../../components/ui/PageSkeleton';
import { apiFetch } from '../../lib/api';
import { formatDateTimeIST, formatTitleCase } from '../../lib/format';
import { registerRazorpayPaymentFailure } from '../../lib/razorpayCheckout.ts';

type WhatsAppBreakdown = {
  sendingRoute: 'PLATFORM_FALLBACK' | 'UNAVAILABLE';
  metaBillingOwner: 'PGMANTRA_PLATFORM' | 'NONE';
  freeAllowance: number;
  allowanceSource: 'RULE' | 'ENV_VERIFIED' | 'NONE';
  messagesUsed: number;
  remainingFreeMessages: number;
  paidMessages: number;
  metaUnitCostPaise: string;
  serviceMarginUnitPaise: string;
  customerUnitChargePaise: string;
  metaCostPaise: string;
  serviceMarginPaise: string;
  totalWalletChargePaise: string;
  explanation: string;
};
type Data = {
  wallet: {
    currency: string;
    balancePaise: string;
    reservedBalancePaise: string;
    availableBalancePaise: string;
    lowBalanceThresholdPaise: string;
    isLowBalance: boolean;
    status: string;
    free_messages_total?: number;
    free_messages_used?: number;
    free_messages_remaining?: number;
    freeQuotaExhausted?: boolean;
    rechargeRequired?: boolean;
  };
  free_messages_total?: number;
  free_messages_used?: number;
  free_messages_remaining?: number;
  free_quota_period?: string;
  free_quota_timezone?: string;
  free_quota_resets_at?: string;
  freeMessagesTotal?: number;
  freeMessagesUsed?: number;
  freeMessagesRemaining?: number;
  freeQuotaExhausted?: boolean;
  freeQuotaPeriod?: string;
  freeQuotaTimezone?: string;
  freeQuotaResetsAt?: string;
  rechargeRequired?: boolean;
  whatsappBilling?: {
    sendingRoute: 'PLATFORM_FALLBACK' | 'UNAVAILABLE';
    metaBillingOwner: 'PGMANTRA_PLATFORM' | 'NONE';
    centralSender?: boolean;
    whatsappStatus: string | null;
    connectedPhoneNumber: string | null;
    verifiedName: string | null;
    usePlatformFallback: boolean;
    breakdown: WhatsAppBreakdown;
    metaAllowanceFact: string;
    freeMessagesTotal?: number;
    freeMessagesUsed?: number;
    freeMessagesRemaining?: number;
    freeQuotaExhausted?: boolean;
    rechargeRequired?: boolean;
  };
  emailPolicy?: {
    monthlyCap: number;
    dailyCapUtc: number;
    scopeNote: string;
    allowedCategories: string[];
  };
  usage: Array<{ id: number; outboxId: number | null; channel: string; provider: string; messageCategory: string; fundingSource: string; providerCostPaise: string; customerChargePaise: string; deliveryState: string; billingStatus: string; retryCount: number; pricingRuleId: number | null; recordedAt: string; outboxStatus?: string | null; lastError?: string | null }>;
  transactions: Array<{ id: number; transactionType: string; direction: string; amountPaise: string; balanceAfterPaise: string; reason: string; usageLedgerId: number | null; createdAt: string }>;
  recentDeliveries?: Array<{ id: number; channel: string; notificationType: string; status: string; attemptCount: number; tenantId: number | null; tenantName: string | null; invoiceId: number | null; invoiceNumber: string | null; deliveredAt: string | null; readAt: string | null; skipReason: string | null; lastError: string | null; createdAt: string; updatedAt: string }>;
};
type CampaignEstimate = {
  messageCategory: string;
  channel: 'EMAIL' | 'WHATSAPP';
  quantity: number;
  estimatedWalletDeductionPaise: string;
  availableBalancePaise: string;
  remainingAfterPaise: string;
  includedQuantity: number;
  canProceed: boolean;
  subscriptionAccessAllowed: boolean;
  breakdown?: WhatsAppBreakdown;
  previewOnly: true;
};
type Recharge = { id:number; merchantOrderId:string; provider:string; providerOrderId:string|null; amountPaise:string; currency:string; status:string; walletTransactionId:number|null; createdAt:string; confirmedAt:string|null };
type Campaign = { id:number; channel:string; status:string; recipientCount:number; includedCount:number; customerChargePaise:string; providerCostPaise:string; capturedChargePaise:string; releasedChargePaise:string; createdAt:string; updatedAt:string };
type CampaignRecipientDetail = {
  id: number;
  tenantId: number;
  tenantName: string;
  invoiceId: number;
  invoiceNumber: string | null;
  channel: string;
  fundingSource: string;
  customerChargePaise: string;
  outboxId: number | null;
  status: string;
  deliveryStatus: string;
  attemptCount: number;
  deliveredAt: string | null;
  readAt: string | null;
  skipReason: string | null;
  lastError: string | null;
  updatedAt: string;
};
type RechargeCheckout = { provider:'RAZORPAY';environment:'TEST'|'LIVE';feeBearerPolicy:'MERCHANT_BEARER'|'CUSTOMER_BEARER'|'DISABLED';keyId:string;orderId:string;amount:number;currency:'INR';checkoutScriptUrl:string };
type CampaignPreview = { campaign:{id:number;status:string;recipientCount:number;includedCount:number;customerChargePaise:string;providerCostPaise:string;availableBalancePaise:string;projectedRemainingPaise:string;recipientSnapshotHash:string;quoteExpiresAt:string};recipients:Array<{tenantId:number;invoiceId:number;channel:string;tenantName:string;invoiceNumber:string;balanceDue:number}> };
declare global { interface Window { Razorpay?: new (options:Record<string,unknown>)=>{open():void;on(event:'payment.failed',handler:(response:unknown)=>void):void} } }

function money(paise: string) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(Number(BigInt(paise)) / 100);
}
function rentMoney(rupees:number){return new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:0}).format(rupees);}
function formatResetMonthIst(iso?: string): string {
  if (!iso) return '1st of next month (IST)';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '1st of next month (IST)';
  return `${new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(d)} (IST)`;
}

const card = 'pg-card-static p-5';

export function NotificationBillingPage() {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [channel, setChannel] = useState<'EMAIL' | 'WHATSAPP'>('WHATSAPP');
  const [messageCategory, setMessageCategory] = useState<string>('RENT_DUE_REMINDER');
  const [quantity, setQuantity] = useState('10');
  const [estimate, setEstimate] = useState<CampaignEstimate | null>(null);
  const [estimateNotice, setEstimateNotice] = useState<{ kind: 'FALLBACK' | 'ERROR'; message: string; estimatedRupees?: string } | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [recharges, setRecharges] = useState<Recharge[]>([]);
  const [campaigns,setCampaigns]=useState<Campaign[]>([]);
  const [campaignAvailableBalance,setCampaignAvailableBalance]=useState('0');
  const [rechargeAmount, setRechargeAmount] = useState('500.00');
  const [recharging, setRecharging] = useState(false);
  const [reconcilingOrderId, setReconcilingOrderId] = useState<number | null>(null);
  const [rechargeError, setRechargeError] = useState<string|null>(null);
  const rechargeKey = useRef<string|null>(null);
  const rechargeInFlightRef = useRef(false);
  const reconcileInFlightRef = useRef<number | null>(null);
  const previewInFlightRef = useRef(false);
  const previewKeyRef = useRef<string | null>(null);
  const confirmInFlightRef = useRef(false);
  const [campaignPreview,setCampaignPreview]=useState<CampaignPreview|null>(null);
  const [campaignBusy,setCampaignBusy]=useState(false);
  const [campaignConfirmed,setCampaignConfirmed]=useState(false);
  const [campaignDispatchNote, setCampaignDispatchNote] = useState<string | null>(null);
  const [expandedCampaignId, setExpandedCampaignId] = useState<number | null>(null);
  const [campaignRecipients, setCampaignRecipients] = useState<CampaignRecipientDetail[]>([]);
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const [recipientsError, setRecipientsError] = useState<string | null>(null);

  const toggleCampaignRecipients = async (campaignId: number) => {
    if (expandedCampaignId === campaignId) {
      setExpandedCampaignId(null);
      setCampaignRecipients([]);
      setRecipientsError(null);
      return;
    }
    setExpandedCampaignId(campaignId);
    setLoadingRecipients(true);
    setRecipientsError(null);
    try {
      const res = await apiFetch<{ recipients: CampaignRecipientDetail[] }>(
        `/api/notification-campaigns/${campaignId}/recipients`
      );
      setCampaignRecipients(res.recipients || []);
    } catch (caught) {
      setCampaignRecipients([]);
      setRecipientsError(
        caught instanceof Error ? caught.message : 'Unable to load campaign recipient details.'
      );
    } finally {
      setLoadingRecipients(false);
    }
  };

  useEffect(() => {
    let live = true;
    setLoading(true);
    Promise.all([apiFetch<Data>('/api/account/notification-commerce'),apiFetch<{recharges:Recharge[]}>('/api/notification-wallet/recharges'),apiFetch<{campaigns:Campaign[];availableBalancePaise:string}>('/api/notification-campaigns')])
      .then(([result,rechargeResult,campaignResult]) => { if (live) { setData(result); setRecharges(rechargeResult.recharges);setCampaigns(campaignResult.campaigns);setCampaignAvailableBalance(campaignResult.availableBalancePaise); setError(null); } })
      .catch((caught) => { if (live) setError(caught instanceof Error ? caught.message : 'Notification billing information is unavailable.'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [reload]);

  const startRecharge = async () => {
    if (recharging || rechargeInFlightRef.current) return;
    const normalized=rechargeAmount.trim();
    if(!/^\d+(?:\.\d{1,2})?$/.test(normalized)||Number(normalized)<=0||!Number.isSafeInteger(Math.round(Number(normalized)*100))){setRechargeError('Enter a positive recharge amount with up to two decimal places.');return;}
    rechargeInFlightRef.current = true;
    setRecharging(true);setRechargeError(null);
    try {
      const [whole,fraction='']=normalized.split('.');const amountPaise=(BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'))).toString();
      if(BigInt(amountPaise)<100n){setRechargeError('Razorpay wallet recharge must be at least ₹1.00.');return;}
      const idempotencyKey=rechargeKey.current??crypto.randomUUID();rechargeKey.current=idempotencyKey;
      const result=await apiFetch<{recharge:Recharge;checkout:RechargeCheckout|null}>('/api/notification-wallet/recharges',{method:'POST',headers:{'Idempotency-Key':idempotencyKey},body:JSON.stringify({amountPaise})});
      setReload(value=>value+1);
      if(!result.checkout){setRechargeError(`Recharge ${result.recharge.status.toLowerCase().replaceAll('_',' ')}. Use reconciliation to check the same order; do not start another recharge.`);return;}
      const checkout=result.checkout;const scriptUrl=new URL(checkout.checkoutScriptUrl);
      const validMode=(checkout.environment==='TEST'&&checkout.keyId.startsWith('rzp_test_'))||(checkout.environment==='LIVE'&&checkout.keyId.startsWith('rzp_live_'));
      if(checkout.provider!=='RAZORPAY'||!validMode||scriptUrl.protocol!=='https:'||scriptUrl.hostname!=='checkout.razorpay.com')throw new Error('Razorpay checkout configuration is invalid.');
      await new Promise<void>((resolve,reject)=>{let script=document.querySelector<HTMLScriptElement>('script[data-pgmantra-razorpay]');if(script&&window.Razorpay){resolve();return;}if(!script){script=document.createElement('script');script.src=scriptUrl.href;script.async=true;script.dataset.pgmantraRazorpay='true';script.onload=()=>resolve();script.onerror=()=>reject(new Error('Razorpay checkout could not be loaded.'));document.head.appendChild(script);}});
      if(!window.Razorpay)throw new Error('Razorpay checkout is unavailable.');
      let checkoutFinished=false;
      const checkoutInstance=new window.Razorpay({key:checkout.keyId,order_id:checkout.orderId,amount:checkout.amount,currency:checkout.currency,name:'PGMantra',description:'Notification wallet recharge',handler:async(response:Record<string,string>)=>{checkoutFinished=true;try{await apiFetch(`/api/notification-wallet/recharges/${result.recharge.id}/confirm`,{method:'POST',body:JSON.stringify(response)});setRechargeError('Payment was received. Wallet credit is applied only after server-side verification.');}catch(caught){setRechargeError(caught instanceof Error?caught.message:'Recharge remains pending server verification.');}finally{setReload(value=>value+1);rechargeKey.current=null;}},modal:{ondismiss:()=>{if(!checkoutFinished)setRechargeError('Checkout was closed before confirmation. Check this recharge status before starting another one.');setReload(value=>value+1);}}});
      registerRazorpayPaymentFailure(checkoutInstance,()=>{checkoutFinished=true;setRechargeError('Razorpay reported that this payment did not complete. If you were charged, check recharge status before retrying.');setReload(value=>value+1);});
      rechargeKey.current=null;checkoutInstance.open();
    }catch(caught){setRechargeError(caught instanceof Error?caught.message:'Recharge checkout could not be started.');}
    finally{rechargeInFlightRef.current=false;setRecharging(false);}
  };

  const reconcileRecharge=async(id:number)=>{if(reconcileInFlightRef.current===id||reconcilingOrderId===id)return;reconcileInFlightRef.current=id;setReconcilingOrderId(id);setRechargeError(null);try{await apiFetch(`/api/notification-wallet/recharges/${id}/reconcile`,{method:'POST'});setReload(value=>value+1);}catch(caught){setRechargeError(caught instanceof Error?caught.message:'Recharge status remains unresolved.');}finally{reconcileInFlightRef.current=null;setReconcilingOrderId(null);}};

  const previewCampaign=async()=>{if(campaignBusy||previewInFlightRef.current)return;previewInFlightRef.current=true;const key=previewKeyRef.current??crypto.randomUUID();previewKeyRef.current=key;setCampaignBusy(true);setCampaignPreview(null);setCampaignConfirmed(false);setCampaignDispatchNote(null);setError(null);try{const result=await apiFetch<CampaignPreview>('/api/notification-campaigns/rent-reminders/preview',{method:'POST',headers:{'Idempotency-Key':key},body:JSON.stringify({channel:'WHATSAPP'})});previewKeyRef.current=null;setCampaignPreview(result);}catch(caught){setError(caught instanceof Error?caught.message:'Campaign preview is unavailable.');}finally{previewInFlightRef.current=false;setCampaignBusy(false);}};
  const confirmCampaign=async()=>{if(!campaignPreview||campaignBusy||confirmInFlightRef.current)return;confirmInFlightRef.current=true;setCampaignBusy(true);setError(null);try{const result=await apiFetch<{dispatchSummary?:{processedCount?:number;sentCount?:number;failedCount?:number;skippedCount?:number}}>(`/api/notification-campaigns/rent-reminders/${campaignPreview.campaign.id}/confirm`,{method:'POST',body:JSON.stringify({recipientSnapshotHash:campaignPreview.campaign.recipientSnapshotHash})});setCampaignConfirmed(true);const s=result?.dispatchSummary;setCampaignDispatchNote(s?`Dispatched: ${s.sentCount??0} sent, ${s.failedCount??0} failed, ${s.skippedCount??0} skipped.`:null);setReload(value=>value+1);}catch(caught){setError(caught instanceof Error?caught.message:'Campaign could not be confirmed. Refresh the preview before trying again.');}finally{confirmInFlightRef.current=false;setCampaignBusy(false);}};

  const requestEstimate = async () => {
    setEstimating(true);
    setEstimate(null);
    setEstimateNotice(null);
    try {
      const result = await apiFetch<CampaignEstimate>('/api/account/notification-commerce/estimate', {
        method: 'POST',
        body: JSON.stringify({ channel, quantity: Number(quantity), messageCategory }),
      });
      setEstimate(result);
    } catch (caught) {
      const msg = caught instanceof Error ? caught.message : 'A reminder estimate is unavailable.';
      const qty = Math.max(1, Number(quantity) || 0);
      const waInfo = data?.whatsappBilling;
      const unitPaise = channel === 'WHATSAPP' ? Number(waInfo?.breakdown.customerUnitChargePaise ?? '14') : 0;
      const metaUnitPaise = channel === 'WHATSAPP' ? Number(waInfo?.breakdown.metaUnitCostPaise ?? '14') : 0;
      const marginUnitPaise = channel === 'WHATSAPP' ? Number(waInfo?.breakdown.serviceMarginUnitPaise ?? '0') : 0;
      if (msg.toLowerCase().includes('confirmed price is not available')) {
        const remainingFree = Math.max(0, waInfo?.breakdown.remainingFreeMessages ?? 0);
        const paidCount = Math.max(0, qty - remainingFree);
        const totalInr = ((paidCount * unitPaise) / 100).toFixed(2);
        const metaInr = ((paidCount * metaUnitPaise) / 100).toFixed(2);
        const marginInr = ((paidCount * marginUnitPaise) / 100).toFixed(2);
        setEstimateNotice({
          kind: 'FALLBACK',
          estimatedRupees: totalInr,
          message:
            channel === 'WHATSAPP'
              ? `Confirmed platform rate is not published yet. Indicative breakdown for ${qty} reminders (${remainingFree} free remaining, ${paidCount} paid): Meta cost ₹${metaInr} + Service margin ₹${marginInr} = ₹${totalInr}.`
              : `Essential authentication and invitation emails are free (₹0.00) to hostel organizations.`,
        });
      } else {
        setEstimateNotice({ kind: 'ERROR', message: msg });
      }
    } finally { setEstimating(false); }
  };

  return <DashboardLayout title="Notification usage & wallet" breadcrumb="Account">
    <div className="space-y-5">
      {error && (
        <ErrorRetryCard
          title="Could not load notification wallet"
          message={error}
          onRetry={() => setReload((value) => value + 1)}
        />
      )}
      {loading ? <PageSkeleton variant="cards" rows={3} label="Loading wallet and usage" /> : data && <>
        <section className={card}>
          <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Notification wallet</h2><p className="text-sm text-slate-500 dark:text-slate-400">Rent payments and PGMantra subscription billing are separate from this balance.</p></div><button type="button" onClick={() => setReload((value) => value + 1)} className="pg-btn-secondary min-h-[38px] px-3 py-1.5 text-sm">Refresh</button></div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3"><div className="rounded-xl border border-slate-200/80 bg-slate-50 p-4 dark:border-slate-800 dark:bg-[#050A14]"><p className="text-xs text-slate-500 dark:text-slate-400">Available</p><p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">{money(data.wallet.availableBalancePaise)}</p></div><div className="rounded-xl border border-slate-200/80 bg-slate-50 p-4 dark:border-slate-800 dark:bg-[#050A14]"><p className="text-xs text-slate-500 dark:text-slate-400">Reserved for in-flight messages</p><p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">{money(data.wallet.reservedBalancePaise)}</p></div><div className="rounded-xl border border-slate-200/80 bg-slate-50 p-4 dark:border-slate-800 dark:bg-[#050A14]"><p className="text-xs text-slate-500 dark:text-slate-400">Wallet status</p><p className="mt-1 font-mono text-lg font-semibold text-slate-900 dark:text-white">{data.wallet.status}</p></div></div>
          {(data.freeQuotaExhausted || data.whatsappBilling?.freeQuotaExhausted) && (data.rechargeRequired || data.whatsappBilling?.rechargeRequired || BigInt(data.wallet.availableBalancePaise) <= 0n) ? (
            <div role="alert" className="mt-4 rounded-xl border border-rose-300 bg-rose-50 p-3.5 text-sm text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
              <p className="font-semibold">Your 150 monthly free WhatsApp messages limit is over.</p>
              <p className="mt-0.5 text-xs">
                Recharge your notification wallet with Razorpay below to send WhatsApp rent reminders, payment receipts, and tenant alerts immediately, or wait until your monthly quota resets on {formatResetMonthIst(data.freeQuotaResetsAt ?? data.free_quota_resets_at)}.
              </p>
            </div>
          ) : data.wallet.isLowBalance && <p role="status" className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">Your available balance is at or below the low-balance threshold ({money(data.wallet.lowBalanceThresholdPaise)}). Once your 150 monthly free messages finish, WhatsApp alerts may pause without sufficient balance.</p>}
          <div className="mt-4 flex flex-wrap items-end gap-3"><label className="grid gap-1 text-sm font-medium text-slate-700 dark:text-slate-200">Recharge amount (INR)<input inputMode="decimal" value={rechargeAmount} onChange={event=>{setRechargeAmount(event.target.value);rechargeKey.current=null;}} className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 dark:border-slate-700 dark:bg-[#050A14]" /></label><button type="button" disabled={recharging} onClick={()=>void startRecharge()} className="pg-btn-primary min-h-11 px-4 py-2 text-sm">{recharging?'Preparing checkout…':'Recharge with Razorpay'}</button></div>
          {rechargeError&&<p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">{rechargeError}</p>}
        </section>

        {data.whatsappBilling && (
          <section className={card} aria-labelledby="whatsapp-route-title">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 id="whatsapp-route-title" className="font-display text-lg font-semibold text-slate-900 dark:text-white">WhatsApp sending route &amp; allowance</h2>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{data.whatsappBilling.breakdown.explanation}</p>
              </div>
              <span className={`rounded-full px-3 py-1 text-xs font-semibold ${
                data.whatsappBilling.sendingRoute === 'PLATFORM_FALLBACK'
                  ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                  : 'bg-rose-500/15 text-rose-800 dark:text-rose-300'
              }`}>
                {data.whatsappBilling.sendingRoute === 'PLATFORM_FALLBACK'
                  ? 'PGMantra Central WhatsApp Active'
                  : 'WhatsApp Sender Pending Server Setup'}
              </span>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 dark:border-slate-800 dark:bg-[#050A14]">
                <p className="text-xs text-slate-500 dark:text-slate-400">Sender mode</p>
                <p className="mt-1 font-semibold text-slate-900 dark:text-white">
                  {data.whatsappBilling.sendingRoute === 'PLATFORM_FALLBACK'
                    ? 'PGMantra Central Sender'
                    : 'Not configured'}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 dark:border-slate-800 dark:bg-[#050A14]">
                <p className="text-xs text-slate-500 dark:text-slate-400">Monthly free allowance</p>
                <p className="mt-1 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                  {data.whatsappBilling.breakdown.freeAllowance} / month
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  Resets {formatResetMonthIst(data.freeQuotaResetsAt ?? data.free_quota_resets_at)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 dark:border-slate-800 dark:bg-[#050A14]">
                <p className="text-xs text-slate-500 dark:text-slate-400">Used / remaining (this month)</p>
                <p className="mt-1 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                  {data.free_messages_used ?? data.whatsappBilling.breakdown.messagesUsed} / {data.free_messages_remaining ?? data.whatsappBilling.breakdown.remainingFreeMessages}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 dark:border-slate-800 dark:bg-[#050A14]">
                <p className="text-xs text-slate-500 dark:text-slate-400">Meta Utility rate</p>
                <p className="mt-1 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">{money(data.whatsappBilling.breakdown.metaUnitCostPaise)}</p>
              </div>
              <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 dark:border-slate-800 dark:bg-[#050A14]">
                <p className="text-xs text-slate-500 dark:text-slate-400">PGMantra margin</p>
                <p className="mt-1 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">{money(data.whatsappBilling.breakdown.serviceMarginUnitPaise)}</p>
              </div>
            </div>
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">{data.whatsappBilling.metaAllowanceFact}</p>
            {data.emailPolicy && (
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                <strong>Email Policy (Resend):</strong> {data.emailPolicy.scopeNote}
              </p>
            )}
          </section>
        )}

        <section className={card} aria-labelledby="reminder-estimate-title">
          <h2 id="reminder-estimate-title" className="font-display text-lg font-semibold text-slate-900 dark:text-white">Estimate notification cost</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Rent reminders, payment receipts, tenant alerts, and operational notices run centrally through PGMantra&apos;s WhatsApp sender. Every account includes 150 free WhatsApp messages every calendar month (resets on the 1st, IST); afterwards, extra messages in the same month debit your notification wallet. Email (Resend) is reserved strictly for authentication OTPs, invitations, password resets, and security alerts at ₹0.00.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-4">
            <div className="grid gap-1 text-sm font-medium text-slate-700 dark:text-slate-200"><label htmlFor="notif-estimate-channel">Delivery channel</label><Select id="notif-estimate-channel" aria-label="Delivery channel" value={channel} onChange={(event) => { const nextChannel = event.target.value as 'EMAIL' | 'WHATSAPP'; setChannel(nextChannel); setMessageCategory(nextChannel === 'EMAIL' ? 'AUTH_OTP' : 'RENT_DUE_REMINDER'); setEstimate(null); setEstimateNotice(null); }} className="min-h-11 rounded-xl border border-slate-200 px-3 dark:border-slate-700 dark:bg-[#050A14]"><option value="WHATSAPP">WhatsApp</option><option value="EMAIL">Email (Auth &amp; Invitations only)</option></Select></div>
            <div className="grid gap-1 text-sm font-medium text-slate-700 dark:text-slate-200"><label htmlFor="notif-estimate-category">Notification category</label><Select id="notif-estimate-category" aria-label="Notification category" value={messageCategory} onChange={(event) => { setMessageCategory(event.target.value); setEstimate(null); setEstimateNotice(null); }} className="min-h-11 rounded-xl border border-slate-200 px-3 dark:border-slate-700 dark:bg-[#050A14]">{channel === 'WHATSAPP' ? (<><option value="RENT_DUE_REMINDER">Rent Due Reminder</option><option value="RENT_OVERDUE_REMINDER">Rent Overdue Reminder</option><option value="PAYMENT_CONFIRMATION">Payment Confirmation (Free)</option><option value="TENANT_ADMISSION">Tenant Admission (Free)</option><option value="COMPLAINT_STATUS">Complaint Status (Free)</option><option value="INFORMATIONAL">Informational / Notice (Free)</option><option value="SEASONAL">Seasonal / Festival (Free)</option></>) : (<><option value="AUTH_OTP">Authentication OTP (Free)</option><option value="PASSWORD_RESET">Password Reset (Free)</option><option value="OWNER_INVITATION">Owner / Manager Invitation (Free)</option><option value="TENANT_INVITATION">Tenant Invitation (Free)</option></>)}</Select></div>
            <label className="grid gap-1 text-sm font-medium text-slate-700 dark:text-slate-200">Number of messages<input type="number" min="1" max="10000" step="1" inputMode="numeric" value={quantity} onChange={(event) => { setQuantity(event.target.value); setEstimate(null); setEstimateNotice(null); }} className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 dark:border-slate-700 dark:bg-[#050A14]" /></label>
            <button type="button" disabled={estimating || !/^[1-9]\d{0,4}$/.test(quantity) || Number(quantity) > 10000} onClick={() => void requestEstimate()} className="pg-btn-primary self-end min-h-11 px-4 py-2 text-sm">{estimating ? 'Calculating…' : 'Estimate cost'}</button>
          </div>
          {estimateNotice && (
            <div role="status" className={`mt-4 rounded-xl border p-4 text-sm ${estimateNotice.kind === 'FALLBACK' ? 'border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-100' : 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200'}`}>
              <p className="font-semibold">
                {estimateNotice.kind === 'FALLBACK' ? `Indicative Estimate: ₹${estimateNotice.estimatedRupees}` : 'Estimate Notice'}
              </p>
              <p className="mt-1 text-xs leading-relaxed">{estimateNotice.message}</p>
            </div>
          )}
          {estimate && <div role="status" className={`mt-4 rounded-xl p-4 text-sm ${estimate.canProceed ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100' : 'bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100'}`}>
            <p>You’re estimating {estimate.quantity} {estimate.messageCategory.replaceAll('_', ' ').toLowerCase()} message(s) by {estimate.channel === 'EMAIL' ? 'email' : 'WhatsApp'}.</p>
            {estimate.breakdown && (
              <div className="mt-3 grid gap-2 rounded-xl border border-black/10 bg-white/80 p-3 text-xs sm:grid-cols-4 dark:border-white/10 dark:bg-[#050A14]">
                <div><span className="text-slate-500 dark:text-slate-400">Route:</span> <strong>{estimate.breakdown.sendingRoute}</strong></div>
                <div><span className="text-slate-500 dark:text-slate-400">Meta billed to:</span> <strong>{estimate.breakdown.metaBillingOwner}</strong></div>
                <div><span className="text-slate-500 dark:text-slate-400">Free allowance / remaining:</span> <strong className="font-mono">{estimate.breakdown.freeAllowance} / {estimate.breakdown.remainingFreeMessages}</strong></div>
                <div><span className="text-slate-500 dark:text-slate-400">Used / Paid count:</span> <strong className="font-mono">{estimate.breakdown.messagesUsed} / {estimate.breakdown.paidMessages}</strong></div>
                <div><span className="text-slate-500 dark:text-slate-400">Meta cost:</span> <strong className="font-mono">{money(estimate.breakdown.metaCostPaise)}</strong></div>
                <div><span className="text-slate-500 dark:text-slate-400">PGMantra margin:</span> <strong className="font-mono">{money(estimate.breakdown.serviceMarginPaise)}</strong></div>
                <div><span className="text-slate-500 dark:text-slate-400">Wallet charge:</span> <strong className="font-mono">{money(estimate.breakdown.totalWalletChargePaise)}</strong></div>
              </div>
            )}
            {estimate.includedQuantity > 0 && <p className="mt-2">{estimate.includedQuantity} covered by your 150 monthly free WhatsApp messages allowance or platform funding.</p>}
            <dl className="mt-3 grid gap-1 sm:grid-cols-3"><dt>Estimated wallet deduction</dt><dd className="font-mono font-semibold">{money(estimate.estimatedWalletDeductionPaise)}</dd><dt>Available balance</dt><dd className="font-mono">{money(estimate.availableBalancePaise)}</dd><dt>Estimated remaining</dt><dd className="font-mono font-semibold">{money(estimate.remainingAfterPaise)}</dd></dl>
            <p className="mt-2">{!estimate.subscriptionAccessAllowed && BigInt(estimate.estimatedWalletDeductionPaise) > 0n ? 'A paid subscription or active grace period is required for chargeable external reminders.' : estimate.canProceed ? 'The current estimate fits the available monthly free quota and wallet balance.' : 'Your 150 monthly free WhatsApp messages limit is over or the current estimate exceeds your available wallet balance. Recharge your wallet to proceed.'} Campaign sending is not available from this preview.</p>
          </div>}
        </section>

        <section className={card} aria-labelledby="campaign-preview-title">
          <h2 id="campaign-preview-title" className="font-display text-lg font-semibold text-slate-900 dark:text-white">Send eligible WhatsApp rent reminders</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Preview opted-in WhatsApp recipients and exact free-allowance / wallet cost before queuing.</p>
          <button type="button" disabled={campaignBusy} onClick={()=>void previewCampaign()} className="pg-btn-secondary mt-4 min-h-11 px-4 py-2 text-sm">{campaignBusy?'Preparing…':'Preview WhatsApp recipients and cost'}</button>
          {campaignPreview&&<div className="mt-4 space-y-3"><div className="grid gap-2 rounded-xl border border-slate-200/80 bg-slate-50 p-4 text-sm sm:grid-cols-4 dark:border-slate-800 dark:bg-[#050A14]"><p>Recipients: <strong className="font-mono">{campaignPreview.campaign.recipientCount}</strong></p><p>Included: <strong className="font-mono">{campaignPreview.campaign.includedCount}</strong></p><p>Wallet charge: <strong className="font-mono">{money(campaignPreview.campaign.customerChargePaise)}</strong></p><p>After confirmation: <strong className="font-mono">{money(campaignPreview.campaign.projectedRemainingPaise)}</strong></p></div><p className="text-xs text-slate-500 dark:text-slate-400">Quote expires {formatDateTimeIST(campaignPreview.campaign.quoteExpiresAt)}. Provider cost estimate: {money(campaignPreview.campaign.providerCostPaise)}.</p><div className="max-h-64 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800"><table className="w-full text-left text-sm"><thead><tr className="border-b border-slate-200 bg-slate-50/80 text-xs text-slate-500 dark:border-slate-800 dark:bg-[#050A14]"><th className="p-2.5">Tenant</th><th className="p-2.5">Invoice</th><th className="p-2.5">Due balance</th><th className="p-2.5">Channel</th></tr></thead><tbody>{campaignPreview.recipients.map(recipient=><tr key={`${recipient.tenantId}:${recipient.invoiceId}`} className="border-b border-slate-100 dark:border-slate-800"><td className="p-2.5">{formatTitleCase(recipient.tenantName)}</td><td className="p-2.5 font-mono text-xs">{recipient.invoiceNumber}</td><td className="p-2.5 font-mono tabular-nums">{rentMoney(recipient.balanceDue)}</td><td className="p-2.5">{recipient.channel}</td></tr>)}</tbody></table></div>{campaignConfirmed?<p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">Campaign confirmed and dispatched. {campaignDispatchNote ?? 'Check recipient delivery status below.'}</p>:<button type="button" disabled={campaignBusy||new Date(campaignPreview.campaign.quoteExpiresAt).getTime()<=Date.now()} onClick={()=>void confirmCampaign()} className="min-h-11 rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50">{campaignBusy?'Confirming…':`Confirm and send ${campaignPreview.campaign.recipientCount} reminders`}</button>}</div>}
        </section>

        <section className={card} aria-labelledby="campaign-history-title">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="campaign-history-title" className="text-lg font-semibold">Campaign delivery and settlement</h2>
              <p className="text-sm text-slate-500">Settled amounts come from delivery outcomes; remaining balance is the current available wallet balance.</p>
            </div>
            <p className="text-sm">Available now: <strong>{money(campaignAvailableBalance)}</strong></p>
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[850px] text-left text-sm">
              <thead>
                <tr className="border-b text-xs text-slate-500">
                  <th className="p-2">Created</th>
                  <th className="p-2">Channel</th>
                  <th className="p-2">Status</th>
                  <th className="p-2">Recipients</th>
                  <th className="p-2">Estimated charge</th>
                  <th className="p-2">Captured</th>
                  <th className="p-2">Released</th>
                  <th className="p-2">Details</th>
                </tr>
              </thead>
              <tbody>
                {campaigns.map((row) => (
                  <tr key={row.id} className="border-b dark:border-slate-800">
                    <td className="p-2">{formatDateTimeIST(row.createdAt)}</td>
                    <td className="p-2">{row.channel}</td>
                    <td className="p-2">{row.status}</td>
                    <td className="p-2">{row.recipientCount}</td>
                    <td className="p-2">{money(row.customerChargePaise)}</td>
                    <td className="p-2">{money(row.capturedChargePaise)}</td>
                    <td className="p-2">{money(row.releasedChargePaise)}</td>
                    <td className="p-2">
                      <button
                        type="button"
                        onClick={() => void toggleCampaignRecipients(row.id)}
                        className="rounded border px-2.5 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                      >
                        {expandedCampaignId === row.id ? 'Hide recipients' : 'View recipients'}
                      </button>
                    </td>
                  </tr>
                ))}
                {!campaigns.length && (
                  <tr>
                    <td colSpan={8} className="p-6">
                      <EmptyState
                        title="No campaigns confirmed"
                        description="Bulk WhatsApp campaigns you preview and confirm will appear here."
                      />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {expandedCampaignId !== null && (
            <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">Campaign #{expandedCampaignId} recipient delivery status</h3>
                <button
                  type="button"
                  onClick={() => {
                    setExpandedCampaignId(null);
                    setCampaignRecipients([]);
                    setRecipientsError(null);
                  }}
                  className="rounded border px-2 py-1 text-xs dark:border-slate-700"
                >
                  Close
                </button>
              </div>
              {loadingRecipients ? (
                <p className="py-4 text-center text-xs text-slate-500">Loading recipient delivery statuses…</p>
              ) : recipientsError ? (
                <p role="alert" className="text-xs text-red-700 dark:text-red-400">{recipientsError}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[780px] text-left text-xs">
                    <thead>
                      <tr className="border-b text-slate-500 dark:border-slate-800">
                        <th className="p-2">Tenant</th>
                        <th className="p-2">Invoice</th>
                        <th className="p-2">Channel</th>
                        <th className="p-2">Delivery status</th>
                        <th className="p-2">Attempts</th>
                        <th className="p-2">Charge</th>
                        <th className="p-2">Skip reason / Last error</th>
                      </tr>
                    </thead>
                    <tbody>
                      {campaignRecipients.map((r) => (
                        <tr key={r.id} className="border-b dark:border-slate-800">
                          <td className="p-2 font-medium">{formatTitleCase(r.tenantName)}</td>
                          <td className="p-2">{r.invoiceNumber || `Invoice #${r.invoiceId}`}</td>
                          <td className="p-2">{r.channel}</td>
                          <td className="p-2">{r.deliveryStatus}</td>
                          <td className="p-2">{r.attemptCount}</td>
                          <td className="p-2">{money(r.customerChargePaise)}</td>
                          <td className="p-2 text-rose-700 dark:text-rose-400">
                            {r.skipReason || r.lastError || '—'}
                          </td>
                        </tr>
                      ))}
                      {!campaignRecipients.length && (
                        <tr>
                          <td colSpan={7} className="p-4 text-center text-slate-500">No recipient records found for this campaign.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>

        <section className={card}><h2 className="text-lg font-semibold">Notification usage</h2><p className="text-sm text-slate-500">Charges are captured for email after provider acceptance and WhatsApp after confirmed delivery.</p><div className="mt-3 overflow-x-auto"><table className="w-full min-w-[920px] text-left text-sm"><thead><tr className="border-b text-xs text-slate-500"><th className="p-2">Date</th><th className="p-2">Category</th><th className="p-2">Channel</th><th className="p-2">Funding</th><th className="p-2">Delivery</th><th className="p-2">Billing</th><th className="p-2">Charge</th><th className="p-2">Reference</th><th className="p-2">Last error / Reason</th></tr></thead><tbody>{data.usage.map((row) => <tr key={row.id} className="border-b dark:border-slate-800"><td className="p-2">{formatDateTimeIST(row.recordedAt)}</td><td className="p-2">{row.messageCategory.replaceAll('_', ' ')}</td><td className="p-2">{row.channel}</td><td className="p-2">{row.fundingSource}</td><td className="p-2">{row.deliveryState}{row.retryCount ? ` · ${row.retryCount} retries` : ''}</td><td className="p-2">{row.billingStatus}</td><td className="p-2">{money(row.customerChargePaise)}</td><td className="p-2">{row.outboxId ? `Message #${row.outboxId}` : '—'}{row.pricingRuleId ? ` · Rule #${row.pricingRuleId}` : ''}</td><td className="p-2 text-xs text-rose-700 dark:text-rose-400">{row.lastError || '—'}</td></tr>)}{!data.usage.length && <tr><td colSpan={9} className="p-8 text-center text-slate-500">No billable or free notification usage has been recorded.</td></tr>}</tbody></table></div></section>

        {Array.isArray(data.recentDeliveries) && (
          <section className={card}>
            <h2 className="text-lg font-semibold">Recent delivery &amp; skip log</h2>
            <p className="text-sm text-slate-500">Includes queued, sent, delivered, read, failed, and skipped notification attempts.</p>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[900px] text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-slate-500">
                    <th className="p-2">Updated</th>
                    <th className="p-2">Tenant</th>
                    <th className="p-2">Invoice</th>
                    <th className="p-2">Type</th>
                    <th className="p-2">Channel</th>
                    <th className="p-2">Status</th>
                    <th className="p-2">Attempts</th>
                    <th className="p-2">Skip reason / Last error</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recentDeliveries.map((item) => (
                    <tr key={item.id} className="border-b dark:border-slate-800">
                      <td className="p-2">{formatDateTimeIST(item.updatedAt)}</td>
                      <td className="p-2">{item.tenantName || (item.tenantId ? `Tenant #${item.tenantId}` : '—')}</td>
                      <td className="p-2">{item.invoiceNumber || (item.invoiceId ? `Invoice #${item.invoiceId}` : '—')}</td>
                      <td className="p-2">{item.notificationType.replaceAll('_', ' ')}</td>
                      <td className="p-2">{item.channel}</td>
                      <td className="p-2">{item.status}</td>
                      <td className="p-2">{item.attemptCount}</td>
                      <td className="p-2 text-xs text-rose-700 dark:text-rose-400">
                        {item.skipReason || item.lastError || '—'}
                      </td>
                    </tr>
                  ))}
                  {!data.recentDeliveries.length && (
                    <tr>
                      <td colSpan={8} className="p-6 text-center text-slate-500">No notification deliveries recorded yet.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section className={card}>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Wallet transactions</h2>
          <div className="mt-3 space-y-2.5 md:hidden">
            {data.transactions.length === 0 ? (
              <EmptyState title="No wallet transactions yet" description="Recharges and per-message deductions will appear here." />
            ) : (
              data.transactions.map((row) => (
                <div
                  key={row.id}
                  className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 text-sm dark:border-white/10 dark:bg-[#050A14]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-medium text-slate-900 dark:text-white">{row.transactionType.replaceAll('_', ' ')}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">{formatDateTimeIST(row.createdAt)}</p>
                    </div>
                    <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                      {row.direction} {money(row.amountPaise)}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                    <span>{row.reason}{row.usageLedgerId ? ` · Usage #${row.usageLedgerId}` : ''}</span>
                    <span className="font-mono tabular-nums">Bal: {money(row.balanceAfterPaise)}</span>
                  </div>
                </div>
              ))
            )}
          </div>
          <div className="mt-3 hidden overflow-x-auto md:block">
            <table className="w-full min-w-[700px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-[#050A14] dark:text-slate-400">
                <tr className="border-b border-slate-200 dark:border-white/10">
                  <th className="p-2.5 font-medium">Date</th>
                  <th className="p-2.5 font-medium">Type</th>
                  <th className="p-2.5 font-medium">Direction</th>
                  <th className="p-2.5 font-medium">Amount</th>
                  <th className="p-2.5 font-medium">Wallet balance after</th>
                  <th className="p-2.5 font-medium">Reason/reference</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                {data.transactions.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.03]">
                    <td className="p-2.5 text-slate-600 dark:text-slate-300">{formatDateTimeIST(row.createdAt)}</td>
                    <td className="p-2.5 font-medium text-slate-900 dark:text-white">{row.transactionType.replaceAll('_', ' ')}</td>
                    <td className="p-2.5 text-slate-600 dark:text-slate-300">{row.direction}</td>
                    <td className="p-2.5 font-mono tabular-nums font-medium text-slate-900 dark:text-white">{money(row.amountPaise)}</td>
                    <td className="p-2.5 font-mono tabular-nums text-slate-600 dark:text-slate-300">{money(row.balanceAfterPaise)}</td>
                    <td className="p-2.5 text-slate-600 dark:text-slate-300">{row.reason}{row.usageLedgerId ? ` · Usage #${row.usageLedgerId}` : ''}</td>
                  </tr>
                ))}
                {!data.transactions.length && (
                  <tr>
                    <td colSpan={6} className="p-6">
                      <EmptyState title="No wallet transactions yet" description="Recharges and per-message deductions will appear here." />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
        <section className={card}>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Recharge history</h2>
          <div className="mt-3 space-y-2.5 md:hidden">
            {recharges.length === 0 ? (
              <EmptyState title="No recharge orders yet" description="Completed or pending wallet recharges will appear here." />
            ) : (
              recharges.map((row) => (
                <div
                  key={row.id}
                  className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 text-sm dark:border-white/10 dark:bg-[#050A14]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono text-xs font-semibold text-slate-900 dark:text-white">{row.merchantOrderId}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">{formatDateTimeIST(row.createdAt)}</p>
                    </div>
                    <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">{money(row.amountPaise)}</span>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <span>{row.status.replaceAll('_', ' ')} · {row.walletTransactionId ? `Transaction #${row.walletTransactionId}` : '—'}</span>
                    {['INITIATION_UNKNOWN', 'PENDING', 'REFUND_UNKNOWN'].includes(row.status) && (
                      <button type="button" disabled={reconcilingOrderId === row.id} onClick={() => void reconcileRecharge(row.id)} className="pg-btn-secondary px-2.5 py-1 text-xs disabled:opacity-60">
                        {reconcilingOrderId === row.id ? 'Checking...' : 'Check status'}
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
          <div className="mt-3 hidden overflow-x-auto md:block">
            <table className="w-full min-w-[700px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-[#050A14] dark:text-slate-400">
                <tr className="border-b border-slate-200 dark:border-white/10">
                  <th className="p-2.5 font-medium">Date</th>
                  <th className="p-2.5 font-medium">Order</th>
                  <th className="p-2.5 font-medium">Amount</th>
                  <th className="p-2.5 font-medium">Status</th>
                  <th className="p-2.5 font-medium">Wallet reference</th>
                  <th className="p-2.5 font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                {recharges.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.03]">
                    <td className="p-2.5 text-slate-600 dark:text-slate-300">{formatDateTimeIST(row.createdAt)}</td>
                    <td className="p-2.5 font-mono text-xs text-slate-900 dark:text-white">{row.merchantOrderId}</td>
                    <td className="p-2.5 font-mono tabular-nums font-medium text-slate-900 dark:text-white">{money(row.amountPaise)}</td>
                    <td className="p-2.5 text-slate-600 dark:text-slate-300">{row.status.replaceAll('_', ' ')}</td>
                    <td className="p-2.5 text-slate-600 dark:text-slate-300">{row.walletTransactionId ? `Transaction #${row.walletTransactionId}` : '—'}</td>
                    <td className="p-2.5">
                      {['INITIATION_UNKNOWN', 'PENDING', 'REFUND_UNKNOWN'].includes(row.status) && (
                        <button type="button" disabled={reconcilingOrderId === row.id} onClick={() => void reconcileRecharge(row.id)} className="pg-btn-secondary px-3 py-1.5 text-xs disabled:opacity-60">
                          {reconcilingOrderId === row.id ? 'Checking...' : 'Check status'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {!recharges.length && (
                  <tr>
                    <td colSpan={6} className="p-6">
                      <EmptyState title="No recharge orders yet" description="Completed or pending wallet recharges will appear here." />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </>}
    </div>
  </DashboardLayout>;
}
