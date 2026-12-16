import { useMemo, useState } from 'react';
import { ArrowRight, Check, Copy, MessageCircle, Plus, Trash2 } from 'lucide-react';
import { PublicToolLayout } from '../../components/public/PublicToolLayout';
import type { FaqEntry } from '../../data/seoSchemas';
import { buildToolWebAppJsonLd } from '../../data/seoSchemas';
import { isExternalMessagingDisabled } from '../../lib/format';
import {
  buildWhatsAppShareUrl,
  calculateRoommateExpenseSplit,
  type RoommateExpenseItem,
  type RoommateMember,
} from '../../lib/publicTools';

const ROOMMATE_FAQS: readonly FaqEntry[] = [
  {
    q: 'How does the Roommate Expense Splitter minimize transfers?',
    a: 'It calculates each person’s total spend against the per-person group share and settles balances using minimal direct transfers between net debtors and net creditors — no circular payments.',
  },
  {
    q: 'Can we track drinking water cans, Wi-Fi, and room groceries together?',
    a: 'Yes. Add any shared hostel item with who paid for it, and the calculator computes one combined WhatsApp-ready settlement message at the end of the week or month.',
  },
  {
    q: 'Do roommates need to download an app or log in?',
    a: 'No login or app download is needed. Calculate right in your phone browser and share the final breakdown in your room WhatsApp group.',
  },
];

const ROOMMATE_GUIDE_PARAGRAPHS = [
  'Sharing a hostel or PG room makes college life affordable, until someone forgets who bought the last ten drinking water cans, who paid the broadband recharge, or who ordered late-night snacks for the group. Small IOUs quickly pile up across four different roommates.',
  'Instead of tracking scattered UPI screenshots, list every roommate once and record each shared expense against the person who paid it. Dividing the combined monthly spend evenly gives each person a net positive or negative balance.',
  'Our settlement calculator pairs the largest debtor directly with the largest creditor so a 4-member room usually settles everything in just two or three clean UPI transfers instead of six separate micro-payments.',
  'If you live in a paying guest hostel and also wish rent receipts, complaint tickets, and maintenance updates were this clear, suggest PGMantra Hostel & PG Management Software to your hostel owner or warden.',
];

export function RoommateExpenseSplitterPage() {
  const [members, setMembers] = useState<RoommateMember[]>([
    { id: 'm1', name: 'Ravi' },
    { id: 'm2', name: 'Karthik' },
    { id: 'm3', name: 'Manoj' },
  ]);
  const [expenses, setExpenses] = useState<RoommateExpenseItem[]>([
    { id: 'e1', description: 'Drinking water cans (20x)', paidById: 'm1', amount: 600 },
    { id: 'e2', description: 'Room Wi-Fi bill', paidById: 'm2', amount: 900 },
    { id: 'e3', description: 'Cleaning supplies', paidById: 'm3', amount: 300 },
  ]);
  const [copied, setCopied] = useState(false);

  const result = useMemo(
    () => calculateRoommateExpenseSplit(members, expenses),
    [members, expenses]
  );

  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    return buildToolWebAppJsonLd({
      name: 'Hostel Roommate Expense Splitter — PGMantra',
      description:
        'Free roommate expense calculator showing who owes whom with minimal UPI settlements and WhatsApp group sharing.',
      url: `${origin}/tools/roommate-expense-splitter`,
      faqs: ROOMMATE_FAQS,
    });
  }, []);

  const addMember = () => {
    const nextIdx = members.length + 1;
    setMembers((prev) => [...prev, { id: `m-${Date.now()}`, name: `Roommate ${nextIdx}` }]);
  };

  const removeMember = (id: string) => {
    if (members.length <= 2) return;
    setMembers((prev) => prev.filter((m) => m.id !== id));
  };

  const addExpense = () => {
    setExpenses((prev) => [
      ...prev,
      {
        id: `e-${Date.now()}`,
        description: 'Shared expense',
        paidById: members[0]?.id ?? 'm1',
        amount: 0,
      },
    ]);
  };

  const removeExpense = (id: string) => {
    if (expenses.length <= 1) return;
    setExpenses((prev) => prev.filter((item) => item.id !== id));
  };

  const copySummary = async () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(result.shareText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <PublicToolLayout
      metaTitle="Hostel Roommate Expense Splitter — PGMantra Hostel & PG Management Software"
      metaDescription="Split hostel roommate expenses, water cans, Wi-Fi and shared groceries. Get minimal who-owes-whom settlement steps ready for WhatsApp."
      canonicalPath="/tools/roommate-expense-splitter"
      jsonLdId="pgmantra-roommate-splitter-jsonld"
      jsonLd={jsonLd}
      badgeText="Hostel Roommate Expense Splitter"
      h1Title="Hostel Roommate Expense Splitter — Hostel & PG Management Software Tool"
      leadSummary="Add your roommates and shared PG expenses to see who owes whom in the fewest UPI transfers, ready to share in your room WhatsApp group."
      guideHeading="How Roommates Can Settle Shared Hostel Expenses in Minutes"
      guideParagraphs={ROOMMATE_GUIDE_PARAGRAPHS}
      faqs={ROOMMATE_FAQS}
      ctaHeadline="Living in a PG? Ask your hostel owner to digitize rent & complaints with PGMantra."
      ctaDescription="Share PGMantra with your hostel owner or warden so residents get clear rent receipts, UPI proof status, and tracked complaint repairs."
      ctaButtonLabel="Explore Free Pilot"
      ctaButtonTo="/pilot"
      calculatorSlot={
        <div className="pg-card-static p-5 sm:p-7">
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="space-y-6 lg:col-span-7">
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  1. Roommates ({members.length})
                </span>
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {members.map((member, idx) => (
                    <div key={member.id} className="flex items-center gap-2">
                      <input
                        type="text"
                        aria-label={`Roommate ${idx + 1} name`}
                        value={member.name}
                        onChange={(e) =>
                          setMembers((prev) =>
                            prev.map((m) =>
                              m.id === member.id ? { ...m, name: e.target.value } : m
                            )
                          )
                        }
                        className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => removeMember(member.id)}
                        disabled={members.length <= 2}
                        aria-label={`Remove ${member.name}`}
                        className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-rose-950/30"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={addMember}
                  className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl border border-dashed border-emerald-400 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-400"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Roommate</span>
                </button>
              </div>

              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  2. Shared Expenses
                </span>
                <div className="mt-2.5 space-y-2.5">
                  {expenses.map((expense, idx) => (
                    <div key={expense.id} className="grid grid-cols-12 items-center gap-2">
                      <input
                        type="text"
                        placeholder="Item"
                        aria-label={`Expense ${idx + 1} description`}
                        value={expense.description}
                        onChange={(e) =>
                          setExpenses((prev) =>
                            prev.map((item) =>
                              item.id === expense.id
                                ? { ...item, description: e.target.value }
                                : item
                            )
                          )
                        }
                        className="col-span-12 min-h-[40px] rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-1.5 text-sm sm:col-span-5 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                      <select
                        aria-label={`Expense ${idx + 1} paid by`}
                        value={expense.paidById}
                        onChange={(e) =>
                          setExpenses((prev) =>
                            prev.map((item) =>
                              item.id === expense.id ? { ...item, paidById: e.target.value } : item
                            )
                          )
                        }
                        className="col-span-6 min-h-[40px] rounded-xl border border-slate-200 bg-[#FAFCFB] px-2.5 py-1.5 text-sm sm:col-span-4 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      >
                        {members.map((m) => (
                          <option key={m.id} value={m.id}>
                            Paid by {m.name || 'Member'}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min={0}
                        aria-label={`Expense ${idx + 1} amount`}
                        value={expense.amount}
                        onChange={(e) =>
                          setExpenses((prev) =>
                            prev.map((item) =>
                              item.id === expense.id
                                ? { ...item, amount: Number(e.target.value) }
                                : item
                            )
                          )
                        }
                        className="col-span-4 min-h-[40px] rounded-xl border border-slate-200 bg-[#FAFCFB] px-2.5 py-1.5 text-sm sm:col-span-2 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => removeExpense(expense.id)}
                        disabled={expenses.length <= 1}
                        aria-label={`Remove ${expense.description}`}
                        className="col-span-2 flex min-h-[40px] items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 sm:col-span-1 dark:border-slate-700"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={addExpense}
                  className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl border border-dashed border-emerald-400 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-400"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Expense</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col justify-between rounded-2xl bg-[#062822] p-6 text-white lg:col-span-5">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
                  Who Owes Whom
                </p>
                <div className="mt-3 flex items-baseline justify-between border-b border-emerald-900 pb-3">
                  <span className="text-sm text-emerald-100/80">Per Person Share</span>
                  <span className="font-mono text-3xl font-extrabold text-white">
                    ₹{result.perPersonShare.toFixed(0)}
                  </span>
                </div>
                <p className="mt-2 text-xs text-emerald-200/80">
                  Total Spend: ₹{result.totalSpend.toFixed(0)} across {members.length} roommates
                </p>

                <div className="mt-4 space-y-2.5">
                  {result.transfers.length === 0 ? (
                    <p className="rounded-xl bg-white/5 px-3.5 py-3 text-sm text-emerald-200">
                      All expenses are already balanced!
                    </p>
                  ) : (
                    result.transfers.map((transfer, idx) => (
                      <div
                        key={`${transfer.fromName}-${transfer.toName}-${idx}`}
                        className="flex items-center justify-between rounded-xl bg-white/10 px-3.5 py-2.5 text-sm"
                      >
                        <span className="inline-flex items-center gap-1.5 font-medium text-white">
                          <span>{transfer.fromName}</span>
                          <ArrowRight className="h-3.5 w-3.5 text-emerald-300" />
                          <span>{transfer.toName}</span>
                        </span>
                        <span className="font-mono font-bold text-emerald-300">
                          ₹{transfer.amount.toFixed(0)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="mt-6 flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={copySummary}
                  className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-white/15 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/25"
                >
                  {copied ? <Check className="h-4 w-4 text-emerald-300" /> : <Copy className="h-4 w-4" />}
                  <span>{copied ? 'Copied!' : 'Copy Summary'}</span>
                </button>
                {!isExternalMessagingDisabled() && (
                  <a
                    href={buildWhatsAppShareUrl(result.shareText)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#10B981] px-3.5 py-2 text-xs font-bold text-[#062822] hover:bg-emerald-400"
                  >
                    <MessageCircle className="h-4 w-4" />
                    <span>WhatsApp Group Share</span>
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
