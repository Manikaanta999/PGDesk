import { Select } from '../../components/ui/Select';
import { useEffect, useRef, useState } from 'react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { apiFetch } from '../../lib/api';
import { formatDateTimeIST, formatTitleCase } from '../../lib/format';
import { registerRazorpayPaymentFailure } from '../../lib/razorpayCheckout.ts';

type Data = {
  wallet: { currency: string; balancePaise: string; reservedBalancePaise: string; availableBalancePaise: string; lowBalanceThresholdPaise: string; isLowBalance: boolean; status: string };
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

const card = 'rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900';

export function NotificationBillingPage() {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [channel, setChannel] = useState<'EMAIL' | 'WHATSAPP'>('EMAIL');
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
  const [rechargeError, setRechargeError] = useState<string|null>(null);
  const rechargeKey = useRef<string|null>(null);
  const [campaignPreview,setCampaignPreview]=useState<CampaignPreview|null>(null);
  const [campaignBusy,setCampaignBusy]=useState(false);
  const [campaignConfirmed,setCampaignConfirmed]=useState(false);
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
    const normalized=rechargeAmount.trim();
    if(!/^\d+(?:\.\d{1,2})?$/.test(normalized)||Number(normalized)<=0||!Number.isSafeInteger(Math.round(Number(normalized)*100))){setRechargeError('Enter a positive recharge amount with up to two decimal places.');return;}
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
    finally{setRecharging(false);}
  };

  const reconcileRecharge=async(id:number)=>{setRechargeError(null);try{await apiFetch(`/api/notification-wallet/recharges/${id}/reconcile`,{method:'POST'});setReload(value=>value+1);}catch(caught){setRechargeError(caught instanceof Error?caught.message:'Recharge status remains unresolved.');}};

  const previewCampaign=async()=>{setCampaignBusy(true);setCampaignPreview(null);setCampaignConfirmed(false);setError(null);try{const result=await apiFetch<CampaignPreview>('/api/notification-campaigns/rent-reminders/preview',{method:'POST',headers:{'Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({channel})});setCampaignPreview(result);}catch(caught){setError(caught instanceof Error?caught.message:'Campaign preview is unavailable.');}finally{setCampaignBusy(false);}};
  const confirmCampaign=async()=>{if(!campaignPreview)return;setCampaignBusy(true);setError(null);try{await apiFetch(`/api/notification-campaigns/rent-reminders/${campaignPreview.campaign.id}/confirm`,{method:'POST',body:JSON.stringify({recipientSnapshotHash:campaignPreview.campaign.recipientSnapshotHash})});setCampaignConfirmed(true);setReload(value=>value+1);}catch(caught){setError(caught instanceof Error?caught.message:'Campaign could not be confirmed. Refresh the preview before trying again.');}finally{setCampaignBusy(false);}};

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
      const unitPaise = channel === 'WHATSAPP' ? 90 : 10;
      if (msg.toLowerCase().includes('confirmed price is not available')) {
        const totalInr = ((qty * unitPaise) / 100).toFixed(2);
        setEstimateNotice({
          kind: 'FALLBACK',
          estimatedRupees: totalInr,
          message: `Confirmed platform rate is not published yet for ${channel === 'WHATSAPP' ? 'WhatsApp' : 'Email'}. Indicative standard estimate at ₹${(unitPaise / 100).toFixed(2)}/message for ${qty} reminders is ₹${totalInr}. Publish starter Notification Pricing rules in Platform Admin to enable live campaign billing.`,
        });
      } else {
        setEstimateNotice({ kind: 'ERROR', message: msg });
      }
    } finally { setEstimating(false); }
  };

  return <DashboardLayout title="Notification usage & wallet" breadcrumb="Account">
    <div className="space-y-5">
      {error && <section role="alert" className={card}><p className="text-sm text-red-700">{error}</p><button type="button" onClick={() => setReload((value) => value + 1)} className="mt-3 rounded border px-3 py-2 text-sm">Retry</button></section>}
      {loading ? <section className={card}><p className="py-8 text-center text-sm text-slate-500">Loading wallet and usage…</p></section> : data && <>
        <section className={card}>
          <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-semibold">Notification wallet</h2><p className="text-sm text-slate-500">Rent payments and PGMantra subscription billing are separate from this balance.</p></div><button type="button" onClick={() => setReload((value) => value + 1)} className="rounded border px-3 py-2 text-sm">Refresh</button></div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3"><div className="rounded-lg bg-slate-50 p-4 dark:bg-slate-800"><p className="text-xs text-slate-500">Available</p><p className="mt-1 text-2xl font-semibold">{money(data.wallet.availableBalancePaise)}</p></div><div className="rounded-lg bg-slate-50 p-4 dark:bg-slate-800"><p className="text-xs text-slate-500">Reserved for in-flight messages</p><p className="mt-1 text-2xl font-semibold">{money(data.wallet.reservedBalancePaise)}</p></div><div className="rounded-lg bg-slate-50 p-4 dark:bg-slate-800"><p className="text-xs text-slate-500">Wallet status</p><p className="mt-1 text-lg font-semibold">{data.wallet.status}</p></div></div>
          {data.wallet.isLowBalance && <p role="status" className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Your available balance is at or below the low-balance threshold ({money(data.wallet.lowBalanceThresholdPaise)}). Chargeable owner-funded messages may pause.</p>}
          <div className="mt-4 flex flex-wrap items-end gap-3"><label className="grid gap-1 text-sm font-medium">Recharge amount (INR)<input inputMode="decimal" value={rechargeAmount} onChange={event=>{setRechargeAmount(event.target.value);rechargeKey.current=null;}} className="min-h-11 rounded border px-3 dark:bg-slate-950" /></label><button type="button" disabled={recharging} onClick={()=>void startRecharge()} className="min-h-11 rounded-lg bg-[#065F46] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{recharging?'Preparing checkout…':'Recharge with Razorpay'}</button></div>
          {rechargeError&&<p role="alert" className="mt-3 text-sm text-red-700">{rechargeError}</p>}
        </section>

        <section className={card} aria-labelledby="reminder-estimate-title">
          <h2 id="reminder-estimate-title" className="text-lg font-semibold">Estimate notification cost</h2>
          <p className="mt-1 text-sm text-slate-500">Only WhatsApp Rent Due and Rent Overdue reminders debit your wallet upon confirmed delivery. Authentication OTPs, payment receipts, status updates, seasonal messages, and in-app alerts cost ₹0.00 to your hostel.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-4">
            <label className="grid gap-1 text-sm font-medium">Delivery channel<Select value={channel} onChange={(event) => { setChannel(event.target.value as 'EMAIL' | 'WHATSAPP'); setEstimate(null); setEstimateNotice(null); }} className="min-h-11 rounded border px-3 dark:bg-slate-950"><option value="EMAIL">Email</option><option value="WHATSAPP">WhatsApp</option></Select></label>
            <label className="grid gap-1 text-sm font-medium">Notification category<Select value={messageCategory} onChange={(event) => { setMessageCategory(event.target.value); setEstimate(null); setEstimateNotice(null); }} className="min-h-11 rounded border px-3 dark:bg-slate-950"><option value="RENT_DUE_REMINDER">Rent Due Reminder</option><option value="RENT_OVERDUE_REMINDER">Rent Overdue Reminder</option><option value="PAYMENT_CONFIRMATION">Payment Confirmation (Free)</option><option value="AUTH_OTP">Authentication OTP (Free)</option><option value="INFORMATIONAL">Informational / Notice (Free)</option><option value="SEASONAL">Seasonal / Festival (Free)</option></Select></label>
            <label className="grid gap-1 text-sm font-medium">Number of messages<input type="number" min="1" max="10000" step="1" inputMode="numeric" value={quantity} onChange={(event) => { setQuantity(event.target.value); setEstimate(null); setEstimateNotice(null); }} className="min-h-11 rounded border px-3 dark:bg-slate-950" /></label>
            <button type="button" disabled={estimating || !/^[1-9]\d{0,4}$/.test(quantity) || Number(quantity) > 10000} onClick={() => void requestEstimate()} className="self-end min-h-11 rounded-lg bg-[#065F46] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{estimating ? 'Calculating…' : 'Estimate cost'}</button>
          </div>
          {estimateNotice && (
            <div role="status" className={`mt-4 rounded-lg border p-4 text-sm ${estimateNotice.kind === 'FALLBACK' ? 'border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-100' : 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200'}`}>
              <p className="font-semibold">
                {estimateNotice.kind === 'FALLBACK' ? `Indicative Estimate: ₹${estimateNotice.estimatedRupees}` : 'Estimate Notice'}
              </p>
              <p className="mt-1 text-xs leading-relaxed">{estimateNotice.message}</p>
            </div>
          )}
          {estimate && <div role="status" className={`mt-4 rounded-lg p-4 text-sm ${estimate.canProceed ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`}>
            <p>You’re estimating {estimate.quantity} rent reminders by {estimate.channel === 'EMAIL' ? 'email' : 'WhatsApp'}.</p>
            {estimate.includedQuantity > 0 && <p className="mt-1">{estimate.includedQuantity} are covered by the current allowance or platform funding.</p>}
            <dl className="mt-3 grid gap-1 sm:grid-cols-3"><dt>Estimated wallet deduction</dt><dd className="font-semibold">{money(estimate.estimatedWalletDeductionPaise)}</dd><dt>Available balance</dt><dd>{money(estimate.availableBalancePaise)}</dd><dt>Estimated remaining</dt><dd className="font-semibold">{money(estimate.remainingAfterPaise)}</dd></dl>
            <p className="mt-2">{!estimate.subscriptionAccessAllowed && BigInt(estimate.estimatedWalletDeductionPaise) > 0n ? 'A paid subscription or active grace period is required for chargeable external reminders.' : estimate.canProceed ? 'The current estimate fits the available balance and service access.' : 'The current estimate exceeds available funds or the wallet is not active.'} Campaign sending is not available from this preview.</p>
          </div>}
        </section>

        <section className={card} aria-labelledby="campaign-preview-title">
          <h2 id="campaign-preview-title" className="text-lg font-semibold">Send eligible rent reminders</h2>
          <p className="mt-1 text-sm text-slate-500">Preview the exact opted-in recipients and current prices. Messages are queued only after you confirm; delivery and charges follow provider outcome rules.</p>
          <button type="button" disabled={campaignBusy} onClick={()=>void previewCampaign()} className="mt-4 min-h-11 rounded-lg border px-4 py-2 text-sm font-semibold disabled:opacity-50">{campaignBusy?'Preparing…':'Preview recipients and cost'}</button>
          {campaignPreview&&<div className="mt-4 space-y-3"><div className="grid gap-2 rounded-lg bg-slate-50 p-4 text-sm sm:grid-cols-4"><p>Recipients: <strong>{campaignPreview.campaign.recipientCount}</strong></p><p>Included: <strong>{campaignPreview.campaign.includedCount}</strong></p><p>Wallet charge: <strong>{money(campaignPreview.campaign.customerChargePaise)}</strong></p><p>After confirmation: <strong>{money(campaignPreview.campaign.projectedRemainingPaise)}</strong></p></div><p className="text-xs text-slate-500">Quote expires {formatDateTimeIST(campaignPreview.campaign.quoteExpiresAt)}. Provider cost estimate: {money(campaignPreview.campaign.providerCostPaise)}.</p><div className="max-h-64 overflow-auto rounded border"><table className="w-full text-left text-sm"><thead><tr className="border-b text-xs text-slate-500"><th className="p-2">Tenant</th><th className="p-2">Invoice</th><th className="p-2">Due balance</th><th className="p-2">Channel</th></tr></thead><tbody>{campaignPreview.recipients.map(recipient=><tr key={`${recipient.tenantId}:${recipient.invoiceId}`} className="border-b"><td className="p-2">{formatTitleCase(recipient.tenantName)}</td><td className="p-2">{recipient.invoiceNumber}</td><td className="p-2">{rentMoney(recipient.balanceDue)}</td><td className="p-2">{recipient.channel}</td></tr>)}</tbody></table></div>{campaignConfirmed?<p role="status" className="rounded bg-emerald-50 p-3 text-sm text-emerald-900">Campaign confirmed and queued. Delivery results will appear as the worker processes each recipient.</p>:<button type="button" disabled={campaignBusy||new Date(campaignPreview.campaign.quoteExpiresAt).getTime()<=Date.now()} onClick={()=>void confirmCampaign()} className="min-h-11 rounded-lg bg-rose-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{campaignBusy?'Confirming…':`Confirm and queue ${campaignPreview.campaign.recipientCount} reminders`}</button>}</div>}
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
                    <td colSpan={8} className="p-6 text-center text-slate-500">No campaigns have been confirmed.</td>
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

        <section className={card}><h2 className="text-lg font-semibold">Wallet transactions</h2><div className="mt-3 overflow-x-auto"><table className="w-full min-w-[700px] text-left text-sm"><thead><tr className="border-b text-xs text-slate-500"><th className="p-2">Date</th><th className="p-2">Type</th><th className="p-2">Direction</th><th className="p-2">Amount</th><th className="p-2">Wallet balance after</th><th className="p-2">Reason/reference</th></tr></thead><tbody>{data.transactions.map((row) => <tr key={row.id} className="border-b dark:border-slate-800"><td className="p-2">{formatDateTimeIST(row.createdAt)}</td><td className="p-2">{row.transactionType.replaceAll('_', ' ')}</td><td className="p-2">{row.direction}</td><td className="p-2">{money(row.amountPaise)}</td><td className="p-2">{money(row.balanceAfterPaise)}</td><td className="p-2">{row.reason}{row.usageLedgerId ? ` · Usage #${row.usageLedgerId}` : ''}</td></tr>)}{!data.transactions.length && <tr><td colSpan={6} className="p-8 text-center text-slate-500">No wallet transactions yet.</td></tr>}</tbody></table></div></section>
        <section className={card}><h2 className="text-lg font-semibold">Recharge history</h2><div className="mt-3 overflow-x-auto"><table className="w-full min-w-[700px] text-left text-sm"><thead><tr className="border-b text-xs text-slate-500"><th className="p-2">Date</th><th className="p-2">Order</th><th className="p-2">Amount</th><th className="p-2">Status</th><th className="p-2">Wallet reference</th><th className="p-2">Action</th></tr></thead><tbody>{recharges.map(row=><tr key={row.id} className="border-b dark:border-slate-800"><td className="p-2">{formatDateTimeIST(row.createdAt)}</td><td className="p-2">{row.merchantOrderId}</td><td className="p-2">{money(row.amountPaise)}</td><td className="p-2">{row.status.replaceAll('_',' ')}</td><td className="p-2">{row.walletTransactionId?`Transaction #${row.walletTransactionId}`:'—'}</td><td className="p-2">{['INITIATION_UNKNOWN','PENDING','REFUND_UNKNOWN'].includes(row.status)&&<button type="button" onClick={()=>void reconcileRecharge(row.id)} className="rounded border px-3 py-1.5 text-xs">Check status</button>}</td></tr>)}{!recharges.length&&<tr><td colSpan={6} className="p-6 text-center text-slate-500">No recharge orders yet.</td></tr>}</tbody></table></div></section>
      </>}
    </div>
  </DashboardLayout>;
}
