import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Copy, MessageCircle } from 'lucide-react';
import { PublicToolLayout } from '../../components/public/PublicToolLayout';
import type { FaqEntry } from '../../data/seoSchemas';
import { buildToolWebAppJsonLd } from '../../data/seoSchemas';
import { isExternalMessagingDisabled } from '../../lib/format';
import {
  buildWhatsAppShareUrl,
  generateWhatsAppRentReminder,
  type ReminderLanguage,
  type ReminderTone,
} from '../../lib/publicTools';

const RENT_FAQS: readonly FaqEntry[] = [
  {
    q: 'What tone works best for hostel rent reminders on WhatsApp?',
    a: 'Start with a polite upcoming reminder 2–3 days before the due date, follow up briefly on the due day with your UPI ID, and send a clear overdue reminder if unpaid after the grace period.',
  },
  {
    q: 'Does sending reminders in Telugu or Tenglish improve faster rent collection?',
    a: 'Yes. Across Vijayawada, Guntur, Tirupati, and Hyderabad hostels, clear Telugu or Tenglish reminders reduce misunderstandings and encourage residents to attach UPI screenshots immediately.',
  },
  {
    q: 'How can I automate rent reminders for 100+ beds without copying one by one?',
    a: 'In PGMantra Hostel & PG Management Software, scheduled due and overdue rent alerts run automatically via WhatsApp and In-App notifications whenever an invoice approaches its due date.',
  },
];

const RENT_GUIDE_PARAGRAPHS = [
  'Manual rent collection every month from 50 to 200 hostel beds takes hours when wardens knock on doors or type individual WhatsApp chats late at night. Worse, awkward or abrupt wording can strain relationships with punctual college students and working professionals who simply forgot the date.',
  'A consistent three-stage reminder cadence solves delayed PG rent cleanly: first a Polite Upcoming message 2–3 days before due date, second a Due Today note with the exact rupee figure and hostel UPI handle, and finally a calm Overdue Follow-up that invites a payment screenshot.',
  'In Andhra Pradesh and Telangana hostels, language comfort matters. Many parents and students respond fastest when reminders are available in Telugu script or familiar Tenglish alongside clear English templates.',
  'Once a resident sends their payment screenshot, verify the UTR or Cash receipt and record it in your hostel ledger immediately so the resident is never bothered by a duplicate reminder. PGMantra automates that complete loop from due alert to sequential PDF receipt.',
];

interface WhatsappRentReminderToolPageProps {
  uiLang?: 'en' | 'te';
}

export function WhatsappRentReminderToolPage({
  uiLang = 'en',
}: WhatsappRentReminderToolPageProps) {
  const [hostelName, setHostelName] = useState('Sri Sai Boys Hostel');
  const [residentName, setResidentName] = useState('Kiran Kumar');
  const [roomBed, setRoomBed] = useState('Room 204 · Bed B');
  const [rentAmount, setRentAmount] = useState(6500);
  const [dueDate, setDueDate] = useState('5th of this month');
  const [tone, setTone] = useState<ReminderTone>('POLITE_UPCOMING');
  const [language, setLanguage] = useState<ReminderLanguage>(
    uiLang === 'te' ? 'TELUGU' : 'ENGLISH'
  );
  const [upiNote, setUpiNote] = useState('srisaihostel@upi (Please share screenshot)');
  const [copied, setCopied] = useState(false);

  const generatedText = useMemo(
    () =>
      generateWhatsAppRentReminder({
        hostelName,
        residentName,
        roomBed,
        rentAmount,
        dueDate,
        tone,
        language,
        upiNote,
      }),
    [hostelName, residentName, roomBed, rentAmount, dueDate, tone, language, upiNote]
  );

  const canonicalPath =
    uiLang === 'te'
      ? '/te/tools/whatsapp-rent-reminder-generator'
      : '/tools/whatsapp-rent-reminder-generator';

  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    return buildToolWebAppJsonLd({
      name: 'WhatsApp Rent Reminder Generator — PGMantra',
      description:
        'Generate polite, due-today, and overdue WhatsApp hostel rent reminder templates in English, Telugu, and Tenglish.',
      url: `${origin}${canonicalPath}`,
      faqs: RENT_FAQS,
    });
  }, [canonicalPath]);

  const copyMessage = async () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(generatedText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const inputClass =
    'mt-1 min-h-[42px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white';

  return (
    <PublicToolLayout
      metaTitle={
        uiLang === 'te'
          ? 'WhatsApp అద్దె రిమైండర్ జనరేటర్ — PGMantra Hostel & PG Management Software'
          : 'WhatsApp Rent Reminder Generator — PGMantra Hostel & PG Management Software'
      }
      metaDescription="Create ready-to-send PG and hostel rent reminders for WhatsApp in English, Telugu, and Tenglish with UPI note and instant wa.me sending."
      canonicalPath={canonicalPath}
      lang={uiLang}
      alternates={[
        { hrefLang: 'en-IN', href: 'https://pgmantra.in/tools/whatsapp-rent-reminder-generator' },
        {
          hrefLang: 'te-IN',
          href: 'https://pgmantra.in/te/tools/whatsapp-rent-reminder-generator',
        },
        {
          hrefLang: 'x-default',
          href: 'https://pgmantra.in/tools/whatsapp-rent-reminder-generator',
        },
      ]}
      jsonLdId="pgmantra-whatsapp-reminder-jsonld"
      jsonLd={jsonLd}
      badgeText={uiLang === 'te' ? 'తెలుగు WhatsApp అద్దె రిమైండర్ టూల్' : 'WhatsApp Rent Reminder Generator'}
      h1Title={
        uiLang === 'te'
          ? 'హాస్టల్ & పీజీ WhatsApp అద్దె రిమైండర్ జనరేటర్ (Hostel & PG Management Software)'
          : 'WhatsApp Rent Reminder Generator for Hostel & PG Management Software'
      }
      leadSummary={
        uiLang === 'te'
          ? 'ఇంగ్లీష్, తెలుగు లేదా తెంగ్లీష్ లో మీ హాస్టల్ విద్యార్థులకు సులభమైన అద్దె రిమైండర్ మెసేజ్‌లను ఒకే క్లిక్‌తో తయారు చేసి WhatsApp లో పంపండి.'
          : 'Create respectful upcoming, due-today, and overdue hostel rent messages in English, Telugu, or Tenglish and send directly on WhatsApp.'
      }
      guideHeading="Best Practices for Collecting Hostel & PG Rent on Time via WhatsApp"
      guideParagraphs={RENT_GUIDE_PARAGRAPHS}
      faqs={RENT_FAQS}
      ctaHeadline="Send automated WhatsApp reminders to 200+ residents in 1 click."
      ctaDescription="PGMantra connects directly to Meta WhatsApp Cloud API so due reminders and payment receipts go out automatically without manual copy-paste."
      calculatorSlot={
        <div className="pg-card-static p-5 sm:p-7">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
              English · తెలుగు · Tenglish Templates
            </span>
            <Link
              to={
                uiLang === 'te'
                  ? '/tools/whatsapp-rent-reminder-generator'
                  : '/te/tools/whatsapp-rent-reminder-generator'
              }
              className="text-xs font-semibold text-[#065F46] underline underline-offset-4 dark:text-emerald-400"
            >
              {uiLang === 'te' ? 'Switch page to English' : 'తెలుగు పేజీలో చూడండి'}
            </Link>
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            <div className="grid gap-4 sm:grid-cols-2 lg:col-span-7">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Hostel Name
                <input
                  type="text"
                  value={hostelName}
                  onChange={(e) => setHostelName(e.target.value)}
                  className={inputClass}
                />
              </label>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Resident Name
                <input
                  type="text"
                  value={residentName}
                  onChange={(e) => setResidentName(e.target.value)}
                  className={inputClass}
                />
              </label>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Room / Bed
                <input
                  type="text"
                  value={roomBed}
                  onChange={(e) => setRoomBed(e.target.value)}
                  className={inputClass}
                />
              </label>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Monthly Rent (₹)
                <input
                  type="number"
                  min={0}
                  value={rentAmount}
                  onChange={(e) => setRentAmount(Number(e.target.value))}
                  className={inputClass}
                />
              </label>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Due Date
                <input
                  type="text"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className={inputClass}
                />
              </label>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                UPI ID / Payment Note
                <input
                  type="text"
                  value={upiNote}
                  onChange={(e) => setUpiNote(e.target.value)}
                  className={inputClass}
                />
              </label>

              <div className="sm:col-span-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Reminder Tone
                </span>
                <div className="mt-1.5 grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-[#FAFCFB] p-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950">
                  {[
                    { value: 'POLITE_UPCOMING', label: 'Polite Upcoming' },
                    { value: 'DUE_TODAY', label: 'Due Today' },
                    { value: 'OVERDUE_FOLLOWUP', label: 'Overdue Follow-up' },
                  ].map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => setTone(item.value as ReminderTone)}
                      className={`rounded-lg px-2 py-2 transition-colors ${
                        tone === item.value
                          ? 'bg-[#065F46] text-white'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="sm:col-span-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Message Language
                </span>
                <div className="mt-1.5 grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-[#FAFCFB] p-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950">
                  {[
                    { value: 'ENGLISH', label: 'English' },
                    { value: 'TELUGU', label: 'తెలుగు (Telugu)' },
                    { value: 'TENGLISH', label: 'Tenglish' },
                  ].map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => setLanguage(item.value as ReminderLanguage)}
                      className={`rounded-lg px-2 py-2 transition-colors ${
                        language === item.value
                          ? 'bg-[#065F46] text-white'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex flex-col justify-between rounded-2xl bg-[#062822] p-6 text-white lg:col-span-5">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
                  WhatsApp Preview
                </p>
                <pre className="mt-3 whitespace-pre-wrap rounded-xl border border-emerald-800/70 bg-[#0A3A31] p-4 font-sans text-sm leading-relaxed text-emerald-50">
                  {generatedText}
                </pre>
              </div>

              <div className="mt-6 flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={copyMessage}
                  className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-white/15 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/25"
                >
                  {copied ? <Check className="h-4 w-4 text-emerald-300" /> : <Copy className="h-4 w-4" />}
                  <span>{copied ? 'Copied!' : 'Copy Text'}</span>
                </button>
                {!isExternalMessagingDisabled() && (
                  <a
                    href={buildWhatsAppShareUrl(generatedText)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#10B981] px-3.5 py-2 text-xs font-bold text-[#062822] hover:bg-emerald-400"
                  >
                    <MessageCircle className="h-4 w-4" />
                    <span>Send on WhatsApp</span>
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
