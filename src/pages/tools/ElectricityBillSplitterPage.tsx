import { useMemo, useState } from 'react';
import { Check, Copy, MessageCircle, Plus, Trash2 } from 'lucide-react';
import { PublicToolLayout } from '../../components/public/PublicToolLayout';
import type { FaqEntry } from '../../data/seoSchemas';
import { buildToolWebAppJsonLd } from '../../data/seoSchemas';
import { isExternalMessagingDisabled } from '../../lib/format';
import { buildWhatsAppShareUrl, calculateElectricitySplit } from '../../lib/publicTools';

const EB_FAQS: readonly FaqEntry[] = [
  {
    q: 'How should PG and hostel owners split AC or room electricity bills fairly?',
    a: 'For sub-metered rooms, subtract previous reading from current reading, multiply by your state per-unit tariff (usually ₹7–₹9/unit for commercial hostels), add any agreed common area share, and split either equally or pro-rata by days stayed.',
  },
  {
    q: 'How does pro-rata electricity splitting handle mid-month move-ins?',
    a: 'Instead of charging a new student who joined on the 16th for all 30 days, pro-rata mode weights each resident by their exact days stayed in that billing cycle so everyone pays fairly.',
  },
  {
    q: 'Can I send the electricity breakdown directly on WhatsApp?',
    a: 'Yes. Click Copy Result or Share on WhatsApp to send an itemized unit reading and ₹ share directly to your room WhatsApp group.',
  },
];

const EB_GUIDE_PARAGRAPHS = [
  'Disputes over monthly electricity bills are one of the most common friction points between hostel wardens and student residents, especially in AC rooms across Vijayawada, Guntur, and Hyderabad. Paper calculations frequently leave out either the sub-meter previous reading proof or fair adjustments when one roommate visits home for ten days during semester holidays.',
  'When calculating room electricity, start by recording both the opening and closing sub-meter kWh readings on the same date every month (for example, the 1st or 25th). Multiply the consumed units by the effective commercial slab rate per unit, including any fixed transformer or common corridor meter charges apportioned to the room.',
  'Equal splitting works well when all residents stayed the entire 30 days and shared appliances uniformly. However, whenever a tenant joins mid-month or vacates early, a pro-rata days split removes arguments immediately because every rupee is weighted against actual occupied days.',
  'Once your breakdown is ready, sharing a clear line-by-line WhatsApp summary builds instant resident trust and speeds up UPI rent + EB settlement. Inside PGMantra Hostel & PG Management Software, owners can track room rents, add utility adjustments, collect UPI proofs, and issue combined GST-ready PDF receipts automatically.',
];

interface EntryRow {
  id: string;
  name: string;
  daysStayed: number;
}

export function ElectricityBillSplitterPage() {
  const [mode, setMode] = useState<'SUBMETER' | 'UNITS' | 'TOTAL_BILL'>('SUBMETER');
  const [previousReading, setPreviousReading] = useState(1420);
  const [currentReading, setCurrentReading] = useState(1685);
  const [directUnits, setDirectUnits] = useState(265);
  const [ratePerUnit, setRatePerUnit] = useState(8);
  const [directBillAmount, setDirectBillAmount] = useState(2400);
  const [commonCharges, setCommonCharges] = useState(200);
  const [splitMode, setSplitMode] = useState<'EQUAL' | 'PRORATA_DAYS'>('PRORATA_DAYS');
  const [entries, setEntries] = useState<EntryRow[]>([
    { id: 'r1', name: 'Bed A — Kiran', daysStayed: 30 },
    { id: 'r2', name: 'Bed B — Sai', daysStayed: 30 },
    { id: 'r3', name: 'Bed C — Arjun', daysStayed: 15 },
  ]);
  const [copied, setCopied] = useState(false);

  const result = useMemo(
    () =>
      calculateElectricitySplit({
        mode,
        previousReading,
        currentReading,
        directUnits,
        ratePerUnit,
        directBillAmount,
        commonCharges,
        splitMode,
        entries,
      }),
    [mode, previousReading, currentReading, directUnits, ratePerUnit, directBillAmount, commonCharges, splitMode, entries]
  );

  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    return buildToolWebAppJsonLd({
      name: 'Hostel Electricity Bill Splitter — PGMantra',
      description:
        'Free PG and hostel electricity sub-meter bill splitter with equal and pro-rata days split plus WhatsApp summary.',
      url: `${origin}/tools/electricity-bill-splitter`,
      faqs: EB_FAQS,
    });
  }, []);

  const addEntry = () => {
    setEntries((prev) => [
      ...prev,
      { id: `r-${Date.now()}`, name: `Bed ${String.fromCharCode(65 + prev.length)}`, daysStayed: 30 },
    ]);
  };

  const removeEntry = (id: string) => {
    if (entries.length <= 1) return;
    setEntries((prev) => prev.filter((item) => item.id !== id));
  };

  const copySummary = async () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(result.shareText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const inputClass =
    'mt-1 min-h-[42px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white';

  return (
    <PublicToolLayout
      metaTitle="Hostel Electricity Bill Splitter — PGMantra Hostel & PG Management Software"
      metaDescription="Split PG room sub-meter units or total EB charges equally or pro-rata by days stayed. Share instant itemized breakdowns on WhatsApp."
      canonicalPath="/tools/electricity-bill-splitter"
      jsonLdId="pgmantra-eb-splitter-jsonld"
      jsonLd={jsonLd}
      badgeText="Hostel Electricity Bill Splitter"
      h1Title="Hostel Electricity Bill Splitter — Hostel & PG Management Software Tool"
      leadSummary="Calculate sub-meter EB units, add optional common corridor charges, and split fairly between roommates by equal beds or exact days stayed."
      guideHeading="How to Calculate Fair Hostel & PG Electricity Splits Without Arguments"
      guideParagraphs={EB_GUIDE_PARAGRAPHS}
      faqs={EB_FAQS}
      ctaHeadline="Automate monthly meter bills & UPI receipts inside PGMantra."
      ctaDescription="Stop calculating monthly room splits by hand. Track bed occupancy, due dates, UPI screenshots, and PDF receipts in one hostel register."
      calculatorSlot={
        <div className="pg-card-static p-5 sm:p-7">
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="space-y-5 lg:col-span-7">
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  1. Meter Reading / Bill Source
                </span>
                <div className="mt-2 grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-[#FAFCFB] p-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950">
                  {[
                    { value: 'SUBMETER', label: 'Sub-meter Readings' },
                    { value: 'UNITS', label: 'Total Units (kWh)' },
                    { value: 'TOTAL_BILL', label: 'Direct ₹ Amount' },
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setMode(opt.value as 'SUBMETER' | 'UNITS' | 'TOTAL_BILL')}
                      className={`rounded-lg px-2.5 py-2 transition-colors ${
                        mode === opt.value
                          ? 'bg-[#065F46] text-white'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                {mode === 'SUBMETER' && (
                  <>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Previous Reading (kWh)
                      <input
                        type="number"
                        min={0}
                        value={previousReading}
                        onChange={(e) => setPreviousReading(Number(e.target.value))}
                        className={inputClass}
                      />
                    </label>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Current Reading (kWh)
                      <input
                        type="number"
                        min={0}
                        value={currentReading}
                        onChange={(e) => setCurrentReading(Number(e.target.value))}
                        className={inputClass}
                      />
                    </label>
                  </>
                )}

                {mode === 'UNITS' && (
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Units Consumed (kWh)
                    <input
                      type="number"
                      min={0}
                      value={directUnits}
                      onChange={(e) => setDirectUnits(Number(e.target.value))}
                      className={inputClass}
                    />
                  </label>
                )}

                {mode === 'TOTAL_BILL' ? (
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Total Room EB Amount (₹)
                    <input
                      type="number"
                      min={0}
                      value={directBillAmount}
                      onChange={(e) => setDirectBillAmount(Number(e.target.value))}
                      className={inputClass}
                    />
                  </label>
                ) : (
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Rate per Unit (₹ / kWh)
                    <input
                      type="number"
                      min={0}
                      step="0.5"
                      value={ratePerUnit}
                      onChange={(e) => setRatePerUnit(Number(e.target.value))}
                      className={inputClass}
                    />
                  </label>
                )}

                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Common Area / Fixed Charge (₹)
                  <input
                    type="number"
                    min={0}
                    value={commonCharges}
                    onChange={(e) => setCommonCharges(Number(e.target.value))}
                    className={inputClass}
                  />
                </label>
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    2. Split Method &amp; Residents ({entries.length})
                  </span>
                  <div className="inline-flex rounded-xl border border-slate-200 bg-[#FAFCFB] p-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950">
                    <button
                      type="button"
                      onClick={() => setSplitMode('EQUAL')}
                      className={`rounded-lg px-2.5 py-1 transition-colors ${
                        splitMode === 'EQUAL'
                          ? 'bg-[#065F46] text-white'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      Equal Split
                    </button>
                    <button
                      type="button"
                      onClick={() => setSplitMode('PRORATA_DAYS')}
                      className={`rounded-lg px-2.5 py-1 transition-colors ${
                        splitMode === 'PRORATA_DAYS'
                          ? 'bg-[#065F46] text-white'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      Pro-rata Days
                    </button>
                  </div>
                </div>

                <div className="mt-3 space-y-2.5">
                  {entries.map((entry, idx) => (
                    <div key={entry.id} className="grid grid-cols-12 items-center gap-2">
                      <input
                        type="text"
                        aria-label={`Resident ${idx + 1} name`}
                        value={entry.name}
                        onChange={(e) =>
                          setEntries((prev) =>
                            prev.map((item) =>
                              item.id === entry.id ? { ...item, name: e.target.value } : item
                            )
                          )
                        }
                        className={`min-h-[40px] rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-white ${
                          splitMode === 'PRORATA_DAYS' ? 'col-span-6 sm:col-span-7' : 'col-span-10 sm:col-span-11'
                        }`}
                      />
                      {splitMode === 'PRORATA_DAYS' && (
                        <input
                          type="number"
                          min={0}
                          max={31}
                          aria-label={`${entry.name} days stayed`}
                          value={entry.daysStayed}
                          onChange={(e) =>
                            setEntries((prev) =>
                              prev.map((item) =>
                                item.id === entry.id
                                  ? { ...item, daysStayed: Number(e.target.value) }
                                  : item
                              )
                            )
                          }
                          className="col-span-4 min-h-[40px] rounded-xl border border-slate-200 bg-[#FAFCFB] px-2.5 py-1.5 text-sm sm:col-span-4 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => removeEntry(entry.id)}
                        aria-label={`Remove ${entry.name}`}
                        disabled={entries.length <= 1}
                        className="col-span-2 flex min-h-[40px] items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 sm:col-span-1 dark:border-slate-700 dark:hover:bg-rose-950/30"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={addEntry}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-dashed border-emerald-400 px-3.5 py-2 text-xs font-semibold text-[#065F46] hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Resident / Bed</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col justify-between rounded-2xl bg-[#062822] p-6 text-white lg:col-span-5">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
                  Monthly Split Breakdown
                </p>
                <div className="mt-3 flex items-baseline justify-between border-b border-emerald-900 pb-3">
                  <span className="text-sm text-emerald-100/80">Total Payable EB</span>
                  <span className="font-mono text-3xl font-extrabold text-white">
                    ₹{result.totalBill.toLocaleString('en-IN')}
                  </span>
                </div>
                {mode !== 'TOTAL_BILL' && (
                  <p className="mt-2 text-xs text-emerald-200/80">
                    {result.unitsConsumed} units × ₹{ratePerUnit} = ₹{result.meterCharge}
                    {result.commonCharges > 0 ? ` + ₹${result.commonCharges} common` : ''}
                  </p>
                )}

                <ul className="mt-4 space-y-2.5 text-sm">
                  {result.rows.map((row) => (
                    <li
                      key={row.id}
                      className="flex items-center justify-between rounded-xl bg-white/5 px-3.5 py-2"
                    >
                      <div>
                        <p className="font-semibold text-white">{row.name}</p>
                        <p className="text-[11px] text-emerald-200/75">
                          {splitMode === 'PRORATA_DAYS'
                            ? `${row.daysStayed} days · ${row.sharePercent}%`
                            : `${row.sharePercent}% equal share`}
                        </p>
                      </div>
                      <span className="font-mono text-base font-bold text-emerald-300">
                        ₹{row.amount.toFixed(0)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-6 flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={copySummary}
                  className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-white/15 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/25"
                >
                  {copied ? <Check className="h-4 w-4 text-emerald-300" /> : <Copy className="h-4 w-4" />}
                  <span>{copied ? 'Copied!' : 'Copy Result'}</span>
                </button>
                {!isExternalMessagingDisabled() && (
                  <a
                    href={buildWhatsAppShareUrl(result.shareText)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#10B981] px-3.5 py-2 text-xs font-bold text-[#062822] hover:bg-emerald-400"
                  >
                    <MessageCircle className="h-4 w-4" />
                    <span>WhatsApp Share</span>
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>
      }
    />
  );
}
