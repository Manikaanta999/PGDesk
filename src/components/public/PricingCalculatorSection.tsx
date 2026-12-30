import { useMemo, useState } from 'react';
import { IndianRupee } from 'lucide-react';
import { formatINR } from '../../lib/format';

export function PricingCalculatorSection() {
  const [calcOffer, setCalcOffer] = useState<'LAUNCH' | 'STANDARD'>('LAUNCH');
  const [calcBilling, setCalcBilling] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const [calcHostels, setCalcHostels] = useState(1);
  const [calcBeds, setCalcBeds] = useState(50);
  const [calcWhatsappMsgs, setCalcWhatsappMsgs] = useState(150);

  const pricingEstimate = useMemo(() => {
    const propsCount = Math.max(1, Math.min(25, calcHostels));
    const bedsCount = Math.max(1, Math.min(1000, calcBeds));
    const firstPropRupees = calcOffer === 'LAUNCH' ? 50 : 99;
    const extraPropRupees = 50;
    const perBedRupees = calcOffer === 'LAUNCH' ? 1 : 3;
    const minMonthly = calcOffer === 'LAUNCH' ? 99 : 149;
    const rawMonthly =
      firstPropRupees + Math.max(0, propsCount - 1) * extraPropRupees + bedsCount * perBedRupees;
    const monthlySubtotal = Math.max(minMonthly, rawMonthly);
    const annualDiscountPct = calcOffer === 'LAUNCH' ? 10 : 15;
    const effectiveMonthlySub =
      calcBilling === 'ANNUAL'
        ? Math.round(monthlySubtotal * (1 - annualDiscountPct / 100))
        : monthlySubtotal;

    const freeMonthlyWhatsapp = 150;
    const billableWhatsappMsgs = Math.max(0, calcWhatsappMsgs - freeMonthlyWhatsapp);
    const whatsappWalletRupees = Math.round(billableWhatsappMsgs * 0.118);
    const combinedMonthlyRupees = Math.round(effectiveMonthlySub + whatsappWalletRupees);
    const perBedEffective = Math.max(1, Math.round(effectiveMonthlySub / bedsCount));

    return {
      monthlySubtotal,
      effectiveMonthlySub,
      annualDiscountPct,
      freeMonthlyWhatsapp,
      billableWhatsappMsgs,
      whatsappWalletRupees,
      combinedMonthlyRupees,
      perBedEffective,
      firstPropRupees,
      perBedRupees,
      minMonthly,
    };
  }, [calcOffer, calcBilling, calcHostels, calcBeds, calcWhatsappMsgs]);

  return (
    <div className="space-y-8">
      <p className="rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-4 text-center text-base font-semibold leading-relaxed text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-100 sm:text-lg">
        30-Day Free Trial · Then from ₹99/month — Launch pricing is ₹1 per occupied bed, plus ₹50 per hostel.
      </p>

      <div className="pg-card-static overflow-hidden border border-slate-200/90 p-6 sm:p-8 dark:border-slate-800">
        <div className="flex flex-col justify-between gap-4 border-b border-slate-200/80 pb-6 lg:flex-row lg:items-end dark:border-slate-800">
          <div className="max-w-2xl">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/70 dark:bg-emerald-950/50 dark:text-emerald-300">
              <IndianRupee className="h-3.5 w-3.5" />
              <span>How PGMantra Charges — Zero Hidden Fees</span>
            </span>
            <h2 className="mt-3 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl dark:text-white">
              Monthly Software &amp; Notifications Calculator
            </h2>
            <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
              Start with a <strong className="text-slate-900 dark:text-white">30-Day Free Trial</strong>. Afterwards, pay a simple per-hostel base + per occupied bed fee, plus pay-as-you-go wallet credits only when you send outbound WhatsApp rent reminders.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <div className="inline-flex rounded-xl border border-slate-200 bg-[#FAFCFB] p-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => setCalcOffer('LAUNCH')}
                className={`rounded-lg px-3 py-1.5 transition-colors ${
                  calcOffer === 'LAUNCH'
                    ? 'bg-[#065F46] text-white'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Launch Offer
              </button>
              <button
                type="button"
                onClick={() => setCalcOffer('STANDARD')}
                className={`rounded-lg px-3 py-1.5 transition-colors ${
                  calcOffer === 'STANDARD'
                    ? 'bg-[#065F46] text-white'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Standard Plan
              </button>
            </div>
            <div className="inline-flex rounded-xl border border-slate-200 bg-[#FAFCFB] p-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => setCalcBilling('MONTHLY')}
                className={`rounded-lg px-3 py-1.5 transition-colors ${
                  calcBilling === 'MONTHLY'
                    ? 'bg-slate-900 text-white dark:bg-emerald-700'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Monthly
              </button>
              <button
                type="button"
                onClick={() => setCalcBilling('ANNUAL')}
                className={`rounded-lg px-3 py-1.5 transition-colors ${
                  calcBilling === 'ANNUAL'
                    ? 'bg-slate-900 text-white dark:bg-emerald-700'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Annual (-{calcOffer === 'LAUNCH' ? '10%' : '15%'})
              </button>
            </div>
          </div>
        </div>

        <div className="mt-6 grid gap-8 lg:grid-cols-12">
          <div className="space-y-5 lg:col-span-7">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-2xl border border-slate-200/80 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="text-slate-700 dark:text-slate-300">Hostel Properties</span>
                  <span className="font-mono text-sm text-[#065F46] dark:text-emerald-400">
                    {calcHostels}
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={10}
                  value={calcHostels}
                  onChange={(e) => setCalcHostels(Number(e.target.value))}
                  aria-label="Number of hostel properties"
                  className="mt-3 w-full accent-[#065F46]"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  ₹{pricingEstimate.firstPropRupees}/mo first hostel + ₹50/extra
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200/80 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="text-slate-700 dark:text-slate-300">Occupied Beds</span>
                  <span className="font-mono text-sm text-[#065F46] dark:text-emerald-400">
                    {calcBeds} beds
                  </span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={400}
                  step={5}
                  value={calcBeds}
                  onChange={(e) => setCalcBeds(Number(e.target.value))}
                  aria-label="Occupied beds count"
                  className="mt-3 w-full accent-[#065F46]"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  ₹{pricingEstimate.perBedRupees}/occupied bed/mo (Min ₹{pricingEstimate.minMonthly}/mo)
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200/80 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="text-slate-700 dark:text-slate-300">WhatsApp Rent Alerts / mo</span>
                  <span className="font-mono text-sm text-[#065F46] dark:text-emerald-400">
                    {calcWhatsappMsgs} msgs
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={600}
                  step={10}
                  value={calcWhatsappMsgs}
                  onChange={(e) => setCalcWhatsappMsgs(Number(e.target.value))}
                  aria-label="Monthly WhatsApp messages"
                  className="mt-3 w-full accent-[#065F46]"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  150 free/mo included · then ₹0.118/WhatsApp alert via wallet
                </p>
                <p className="mt-1 text-[10px] leading-4 text-amber-700 dark:text-amber-300">
                  Wallet debits apply only after your 150 monthly free alerts (IST reset). Meta rates &amp; rules may vary.
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200/80 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="text-slate-700 dark:text-slate-300">Auth &amp; Activation Emails / mo</span>
                  <span className="font-mono text-sm text-[#065F46] dark:text-emerald-400">
                    ₹0.00
                  </span>
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
                  OTPs, owner &amp; resident invitations, password resets, and security alerts stay free via Resend. Rent reminders &amp; hostel operational updates run via WhatsApp &amp; In-App.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-col justify-between rounded-2xl border border-emerald-500/25 bg-slate-950 p-6 text-white lg:col-span-5">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
                Estimated Monthly Breakdown
              </p>
              <div className="mt-4 space-y-3 border-b border-white/15 pb-4 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">
                    Software Subscription ({calcOffer === 'LAUNCH' ? 'Launch' : 'Standard'})
                  </span>
                  <span className="font-mono font-semibold text-white">
                    {formatINR(pricingEstimate.effectiveMonthlySub)}/mo
                  </span>
                </div>
                {calcBilling === 'ANNUAL' && (
                  <div className="flex items-center justify-between text-xs text-emerald-400">
                    <span>Annual plan savings ({pricingEstimate.annualDiscountPct}% off)</span>
                    <span className="font-mono">
                      -{formatINR(pricingEstimate.monthlySubtotal - pricingEstimate.effectiveMonthlySub)}/mo
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">
                    WhatsApp Wallet ({pricingEstimate.billableWhatsappMsgs > 0 ? `${pricingEstimate.billableWhatsappMsgs} paid after 150 free` : 'Covered by 150 free/mo'})
                  </span>
                  <span className="font-mono font-semibold text-white">
                    {formatINR(pricingEstimate.whatsappWalletRupees)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">
                    Account &amp; Security Emails (Resend)
                  </span>
                  <span className="font-mono font-semibold text-white">₹0</span>
                </div>
              </div>
            </div>

            <div className="mt-4">
              <div className="flex items-baseline justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
                  Estimated Total / Month
                </span>
                <span className="font-mono text-3xl font-extrabold text-white">
                  {formatINR(pricingEstimate.combinedMonthlyRupees)}
                </span>
              </div>
              <p className="mt-1.5 text-xs text-emerald-200/80">
                30-Day Free Trial first · Effective{' '}
                <strong className="text-white">~₹{pricingEstimate.perBedEffective}/bed/month</strong> ·
                In-App alerts free.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
