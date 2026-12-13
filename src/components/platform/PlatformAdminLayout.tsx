import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BarChart3, Building2, History, Layers, LogOut, Mail, Moon, Sun, Tag, UserCheck, UserPlus, Wallet } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { PgMantraaLogo } from '../brand/PgMantraaLogo';
import { SeoHead } from '../seo/SeoHead';

export type PlatformAdminSection = 'organizations' | 'pricing' | 'coupons' | 'leads' | 'overview' | 'audit' | 'invitations' | 'notificationPricing';

interface PlatformAdminLayoutProps {
  activeSection: PlatformAdminSection;
  title: string;
  subtitle?: string;
  onBeforeNavigateSection?: (nextSection: PlatformAdminSection) => boolean;
  children: React.ReactNode;
}

export function PlatformAdminLayout({
  activeSection,
  title,
  subtitle,
  onBeforeNavigateSection,
  children,
}: PlatformAdminLayoutProps) {
  const { user, darkMode, toggleDarkMode, logout } = useAuth();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const handleSectionClick = (
    event: React.MouseEvent<HTMLAnchorElement>,
    section: PlatformAdminSection
  ) => {
    if (onBeforeNavigateSection && !onBeforeNavigateSection(section)) {
      event.preventDefault();
    }
  };

  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title={`${title} | PGMantra Platform Admin`}
        description="PGMantra platform administration workspace."
        robots="noindex,nofollow"
      />
      <header className="sticky top-0 z-20 border-b border-slate-200/90 bg-white/85 backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-900/85">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="mb-1.5 flex items-center gap-2">
                <PgMantraaLogo variant="full" size="sm" />
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Platform
                </span>
              </div>
              <h1 className="mt-0.5 font-display text-xl font-bold text-slate-900 sm:text-2xl dark:text-white">
                {title}
              </h1>
              {subtitle && (
                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">{subtitle}</p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              {user && (
                <div className="hidden items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs sm:inline-flex dark:border-slate-700 dark:bg-slate-950">
                  <UserCheck className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400" aria-hidden="true" />
                  <div className="leading-tight">
                    <p className="font-semibold text-slate-900 dark:text-white">{user.name}</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">{user.email}</p>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={toggleDarkMode}
                aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {darkMode ? (
                  <Sun className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Moon className="h-4 w-4" aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleLogout()}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>Sign out</span>
              </button>
            </div>
          </div>

          <nav aria-label="Platform administration sections" className="flex flex-wrap items-center gap-2">
            <Link
              to="/platform-admin"
              aria-current={activeSection === 'organizations' ? 'page' : undefined}
              onClick={(e) => handleSectionClick(e, 'organizations')}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                activeSection === 'organizations'
                  ? 'bg-[#065F46] text-white shadow-2xs'
                  : 'border border-slate-200 bg-white text-slate-700 hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Organizations</span>
            </Link>

            <Link
              to="/platform-admin/business"
              aria-current={activeSection === 'overview' ? 'page' : undefined}
              onClick={(e) => handleSectionClick(e, 'overview')}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                activeSection === 'overview'
                  ? 'bg-[#065F46] text-white shadow-2xs'
                  : 'border border-slate-200 bg-white text-slate-700 hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            ><BarChart3 className="h-3.5 w-3.5" aria-hidden="true"/><span>Business overview</span></Link>

            <Link
              to="/platform-admin/audit"
              aria-current={activeSection === 'audit' ? 'page' : undefined}
              onClick={(e) => handleSectionClick(e, 'audit')}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                activeSection === 'audit'
                  ? 'bg-[#065F46] text-white shadow-2xs'
                  : 'border border-slate-200 bg-white text-slate-700 hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            ><History className="h-3.5 w-3.5" aria-hidden="true"/><span>Audit history</span></Link>

            <Link
              to="/platform-admin/leads"
              aria-current={activeSection === 'leads' ? 'page' : undefined}
              onClick={(e) => handleSectionClick(e, 'leads')}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                activeSection === 'leads'
                  ? 'bg-[#065F46] text-white shadow-2xs'
                  : 'border border-slate-200 bg-white text-slate-700 hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Demo requests</span>
            </Link>

            <Link
              to="/platform-admin/pricing"
              aria-current={activeSection === 'pricing' ? 'page' : undefined}
              onClick={(e) => handleSectionClick(e, 'pricing')}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                activeSection === 'pricing'
                  ? 'bg-[#065F46] text-white shadow-2xs'
                  : 'border border-slate-200 bg-white text-slate-700 hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Pricing Catalog</span>
            </Link>
            <Link
              to="/platform-admin/coupons"
              aria-current={activeSection === 'coupons' ? 'page' : undefined}
              onClick={(e) => handleSectionClick(e, 'coupons')}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${
                activeSection === 'coupons'
                  ? 'bg-[#065F46] text-white shadow-2xs'
                  : 'border border-slate-200 bg-white text-slate-700 hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <Tag className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Coupons</span>
            </Link>
            <Link to="/platform-admin/invitations" aria-current={activeSection === 'invitations' ? 'page' : undefined}
              onClick={(e) => handleSectionClick(e, 'invitations')}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${activeSection === 'invitations' ? 'bg-[#065F46] text-white shadow-2xs' : 'border border-slate-200 bg-white text-slate-700 hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
              <Mail className="h-3.5 w-3.5" aria-hidden="true" /><span>Owner invitations</span>
            </Link>
            <Link to="/platform-admin/notification-pricing" aria-current={activeSection === 'notificationPricing' ? 'page' : undefined}
              onClick={(e) => handleSectionClick(e, 'notificationPricing')}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${activeSection === 'notificationPricing' ? 'bg-[#065F46] text-white shadow-2xs' : 'border border-slate-200 bg-white text-slate-700 hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
              <Wallet className="h-3.5 w-3.5" aria-hidden="true" /><span>Notification pricing</span>
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">{children}</main>
    </div>
  );
}
