import { Link } from 'react-router-dom';
import { Moon, Snowflake, Sun } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { PgMantraaLogo } from '../brand/PgMantraaLogo';

export function PublicFooter() {
  const { darkMode, toggleDarkMode, snowEnabled, toggleSnow } = useAuth();

  return (
    <footer className="border-t border-white/75 bg-white/65 py-12 backdrop-blur-xl dark:border-white/10 dark:bg-[#050C1A]/75">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="grid gap-8 md:grid-cols-12">
          <div className="md:col-span-4">
            <Link to="/" className="inline-flex">
              <PgMantraaLogo variant="full" size="md" />
            </Link>
            <p className="mt-3 text-sm leading-relaxed text-slate-500 dark:text-slate-400">
              Smart Hostel &amp; PG Management Software built for Indian hostel owners, branch wardens, and student residents.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={toggleDarkMode}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-700 hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-900"
              >
                {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                <span>{darkMode ? 'Light' : 'Dark'}</span>
              </button>
              <button
                type="button"
                onClick={toggleSnow}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                  snowEnabled
                    ? 'border-cyan-500/60 bg-cyan-500/10 text-cyan-700 dark:border-cyan-400/50 dark:text-cyan-300'
                    : 'border-slate-200 text-slate-700 hover:border-cyan-500/40 hover:text-cyan-700 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-900'
                }`}
              >
                <Snowflake className="h-3.5 w-3.5" />
                <span>{snowEnabled ? 'Snow On' : 'Winter Snow'}</span>
              </button>
            </div>
          </div>

          <div className="md:col-span-4">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              AP, TS &amp; Pan-India Cities
            </p>
            <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm text-slate-600 dark:text-slate-300">
              <Link to="/hostels/guntur" className="hover:text-[#065F46] dark:hover:text-emerald-400">Hostels in Guntur</Link>
              <Link to="/hostels/vijayawada" className="hover:text-[#065F46] dark:hover:text-emerald-400">Hostels in Vijayawada</Link>
              <Link to="/hostels/visakhapatnam" className="hover:text-[#065F46] dark:hover:text-emerald-400">Hostels in Vizag</Link>
              <Link to="/hostels/tirupati" className="hover:text-[#065F46] dark:hover:text-emerald-400">Hostels in Tirupati</Link>
              <Link to="/hostels/hyderabad" className="hover:text-[#065F46] dark:hover:text-emerald-400">Hostels in Hyderabad</Link>
              <Link to="/hostels/bengaluru" className="hover:text-[#065F46] dark:hover:text-emerald-400">Hostels in Bengaluru</Link>
              <Link to="/hostels/pune" className="hover:text-[#065F46] dark:hover:text-emerald-400">Hostels in Pune</Link>
              <Link to="/hostels/delhi-ncr" className="hover:text-[#065F46] dark:hover:text-emerald-400">Hostels in Delhi NCR</Link>
            </div>
          </div>

          <div className="md:col-span-4">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Free Tools &amp; Owner Resources
            </p>
            <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm text-slate-600 dark:text-slate-300">
              <Link to="/tools" className="hover:text-[#065F46] dark:hover:text-emerald-400">Free Owner Tools</Link>
              <Link to="/tools/electricity-bill-splitter" className="hover:text-[#065F46] dark:hover:text-emerald-400">Electricity Splitter</Link>
              <Link to="/tools/whatsapp-rent-reminder-generator" className="hover:text-[#065F46] dark:hover:text-emerald-400">Rent Reminder Tool</Link>
              <Link to="/tools/roommate-expense-splitter" className="hover:text-[#065F46] dark:hover:text-emerald-400">Roommate Splitter</Link>
              <Link to="/pilot" className="hover:text-[#065F46] dark:hover:text-emerald-400">Free 30-Day Pilot</Link>
              <Link to="/partners" className="hover:text-[#065F46] dark:hover:text-emerald-400">Vendor Partners</Link>
              <Link to="/pricing" className="hover:text-[#065F46] dark:hover:text-emerald-400">Pricing &amp; Calculator</Link>
              <Link to="/whatsapp" className="hover:text-[#065F46] dark:hover:text-emerald-400">WhatsApp Reminders</Link>
              <Link to="/security" className="hover:text-[#065F46] dark:hover:text-emerald-400">Security &amp; Privacy</Link>
              <Link to="/help" className="hover:text-[#065F46] dark:hover:text-emerald-400">Help &amp; FAQs</Link>
              <Link to="/blog" className="hover:text-[#065F46] dark:hover:text-emerald-400">Hostel Owner Guides</Link>
              <Link to="/hostel-management-software-vijayawada" className="hover:text-[#065F46] dark:hover:text-emerald-400">Vijayawada Software</Link>
              <Link to="/hostel-management-software-guntur" className="hover:text-[#065F46] dark:hover:text-emerald-400">Guntur Software</Link>
              <Link to="/te" className="hover:text-[#065F46] dark:hover:text-emerald-400">తెలుగు (Telugu)</Link>
              <Link to="/hostels" className="hover:text-[#065F46] dark:hover:text-emerald-400">Hostel Directory</Link>
              <Link to="/about" className="hover:text-[#065F46] dark:hover:text-emerald-400">About</Link>
              <Link to="/contact" className="hover:text-[#065F46] dark:hover:text-emerald-400">Contact</Link>
              <Link to="/privacy" className="hover:text-[#065F46] dark:hover:text-emerald-400">Privacy Policy</Link>
              <Link to="/terms" className="hover:text-[#065F46] dark:hover:text-emerald-400">Terms &amp; Conditions</Link>
              <Link to="/login" className="hover:text-[#065F46] dark:hover:text-emerald-400">Owner Login</Link>
              <Link to="/login?role=tenant" className="hover:text-[#065F46] dark:hover:text-emerald-400">Resident Login</Link>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
