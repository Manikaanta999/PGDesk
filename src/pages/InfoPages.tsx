import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Mail, Phone } from 'lucide-react';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';
import { SUPPORT_CONTACT_CONFIG } from '../config/marketing';
import { isExternalMessagingDisabled } from '../lib/format';

interface InfoShellProps {
  title: string;
  subtitle: string;
  metaTitle: string;
  metaDescription: string;
  canonicalPath: string;
  children: React.ReactNode;
}

function InfoShell({
  title,
  subtitle,
  metaTitle,
  metaDescription,
  canonicalPath,
  children,
}: InfoShellProps) {
  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead title={metaTitle} description={metaDescription} canonicalPath={canonicalPath} />

      <PublicNavbar />

      <main className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Home</span>
        </Link>

        <h1 className="mt-5 font-display text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
          {title}
        </h1>
        <p className="mt-2 text-base text-slate-600 dark:text-slate-400">{subtitle}</p>

        <div className="pg-card-static mt-8 space-y-6 p-6 text-base leading-relaxed text-slate-700 sm:p-8 dark:text-slate-300">
          {children}
        </div>
      </main>

      <PublicFooter />
    </div>
  );
}

export function AboutPage() {
  return (
    <InfoShell
      title="About PGMantra"
      subtitle="A modern digital hostel register built for Indian hostel and PG owners."
      metaTitle="About PGMantra — Hostel & PG Management Software"
      metaDescription="Learn how PGMantra helps Indian hostel and PG owners in Andhra Pradesh, Telangana, and pan-India digitize beds, rent receipts, KYC, complaints, and WhatsApp alerts."
      canonicalPath="/about"
    >
      <p>
        Many hostels and PGs across India still manage student details, room beds, monthly rent payments, and repair
        notes in paper registers or scattered chat threads. When a student asks for a past receipt or a parent calls
        to confirm a bed, checking old books wastes valuable time.
      </p>
      <p>
        PGMantra brings daily hostel operations into one fast, mobile-first workspace. Owners and wardens can track
        vacant beds, admit students with encrypted Aadhaar/ID storage, verify Cash &amp; UPI payments, issue PDF
        receipts, track kitchen and utility expenses, and send automated WhatsApp and email rent reminders.
      </p>
      <p>
        Built first with feedback from hostel operators in Andhra Pradesh and Telangana and ready for student &amp;
        working-professional PGs across India.
      </p>
    </InfoShell>
  );
}

export function ContactPage() {
  const hasEmail = Boolean(SUPPORT_CONTACT_CONFIG.email);
  const hasPhone = Boolean(SUPPORT_CONTACT_CONFIG.phone);

  return (
    <InfoShell
      title="Contact Us"
      subtitle="Need help setting up your hostel, onboarding residents, or requesting a walkthrough on PGMantra?"
      metaTitle="Contact PGMantra — Support & Hostel Onboarding"
      metaDescription="Contact the PGMantra support team or request a guided onboarding demo for your PG or student hostel."
      canonicalPath="/contact"
    >
      <p>
        PGMantra works directly in your smartphone or desktop browser with clear owner, manager, and student portals.
      </p>
      {hasEmail || hasPhone ? (
        <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-5 dark:border-slate-800 dark:bg-slate-950">
          {hasPhone && (
            <div className="flex items-center gap-2.5 text-base">
              <Phone className="h-4 w-4 text-teal-700 dark:text-teal-400" />
              <span className="font-medium">Support Phone:</span>
              <span className="font-mono">{SUPPORT_CONTACT_CONFIG.phone}</span>
            </div>
          )}
          {hasEmail && (
            <div className="flex items-center gap-2.5 text-base">
              <Mail className="h-4 w-4 text-teal-700 dark:text-teal-400" />
              <span className="font-medium">Support Email:</span>
              {isExternalMessagingDisabled() ? (
                <span className="font-mono text-teal-700 dark:text-teal-400">
                  {SUPPORT_CONTACT_CONFIG.email}
                </span>
              ) : (
                <a
                  href={`mailto:${SUPPORT_CONTACT_CONFIG.email}`}
                  className="font-mono text-teal-700 hover:underline dark:text-teal-400"
                >
                  {SUPPORT_CONTACT_CONFIG.email}
                </a>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
          <p className="font-semibold text-slate-900 dark:text-white">How to get help</p>
          <p className="mt-1">
            If you are a resident, sign in to your Resident Portal or call the warden number shown on your hostel page.
            If you are a hostel owner looking to onboard your building, submit a quick demo request below.
          </p>
        </div>
      )}
      <div className="flex flex-wrap gap-3 pt-2">
        <Link
          to="/#request-demo"
          className="pg-btn-primary min-h-[44px] px-5 py-2.5 text-sm"
        >
          Request a Demo
        </Link>
        <Link
          to="/login"
          className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
        >
          Sign In
        </Link>
      </div>
    </InfoShell>
  );
}

export function PrivacyPolicyPage() {
  return (
    <InfoShell
      title="Privacy Policy"
      subtitle="How PGMantra protects your hostel, student, and payment records."
      metaTitle="Privacy Policy — PGMantra"
      metaDescription="Read how PGMantra secures student KYC documents, resident details, and hostel financial data."
      canonicalPath="/privacy"
    >
      <div>
        <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
          1. Information Saved in Your Hostel Register
        </h2>
        <p className="mt-1">
          PGMantra stores the property, room, resident, rent invoice, payment proof, and maintenance details entered by
          hostel owners, authorized managers, and residents.
        </p>
      </div>
      <div>
        <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
          2. Private Access &amp; Encrypted KYC Documents
        </h2>
        <p className="mt-1">
          Student phone numbers, rent ledgers, and uploaded identity documents are encrypted server-side and isolated
          to your organization&apos;s authenticated accounts. Public hostel listings show only general property details,
          room pricing ranges, and empty bed counts.
        </p>
      </div>
      <div>
        <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
          3. Resident Messaging &amp; Opt-Out Control
        </h2>
        <p className="mt-1">
          WhatsApp and email rent alerts respect resident consent settings. Any resident can reply STOP on WhatsApp or
          update preferences in their portal at any time. We never sell student lists or hostel records to third parties.
        </p>
      </div>
    </InfoShell>
  );
}

export function TermsPage() {
  return (
    <InfoShell
      title="Terms and Conditions"
      subtitle="Clear terms for using the PGMantra hostel management platform."
      metaTitle="Terms and Conditions — PGMantra"
      metaDescription="Terms of service for hostel owners, managers, and residents using PGMantra."
      canonicalPath="/terms"
    >
      <div>
        <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
          1. Subscription, Pilot &amp; Notification Credits
        </h2>
        <p className="mt-1">
          Eligible new hostel accounts start with a pilot or 30-day free trial before any recurring subscription fee
          applies. Optional outbound WhatsApp and email automation credits are transparently metered in your owner
          Message Wallet with upfront pricing previews.
        </p>
      </div>
      <div>
        <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
          2. Account &amp; Data Accuracy
        </h2>
        <p className="mt-1">
          Hostel owners and managers are responsible for safeguarding credentials, inviting only trusted wardens, and
          verifying recorded payments, security deposits, and student KYC details.
        </p>
      </div>
      <div>
        <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
          3. Resident Rent &amp; UPI Transfers
        </h2>
        <p className="mt-1">
          PGMantra records Cash and UPI rent payments and generates receipts. Resident rent transfers go directly from
          the student to the hostel owner&apos;s configured UPI ID or bank account.
        </p>
      </div>
    </InfoShell>
  );
}
