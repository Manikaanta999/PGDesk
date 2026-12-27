import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Menu, Moon, Snowflake, Sun, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { PgMantraaLogo } from '../brand/PgMantraaLogo';
import { LanguageSwitcher } from '../ui/LanguageSwitcher';

interface PublicNavbarProps {
  rightMeta?: string;
  primaryCtaLabel?: string;
  primaryCtaHref?: string;
}

export function PublicNavbar({
  rightMeta,
  primaryCtaLabel,
  primaryCtaHref,
}: PublicNavbarProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { user, darkMode, toggleDarkMode, snowEnabled, toggleSnow } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const isHome = location.pathname === '/';

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname, location.hash]);

  const navItems = [
    { label: 'Home', href: '/', isRoute: true },
    { label: 'Browse Hostels', href: '/hostels', isRoute: true },
    { label: 'Tools', href: '/tools', isRoute: true },
    { label: 'Pricing', href: '/pricing', isRoute: true },
    { label: 'About', href: '/about', isRoute: true },
    { label: 'Contact', href: '/contact', isRoute: true },
  ];

  const ctaTarget = primaryCtaHref ?? (isHome ? '#request-demo' : '/#request-demo');
  const ctaText = primaryCtaLabel ?? 'List Your Hostel';

  return (
    <header className="sticky top-0 z-50 w-full border-b border-white/70 bg-white/70 shadow-[0_6px_28px_rgba(6,95,70,0.05)] backdrop-blur-xl dark:border-white/10 dark:bg-[#050C1A]/75 dark:shadow-[0_8px_32px_rgba(0,0,0,0.45)]">
      <div
        className="mx-auto flex max-w-7xl items-center justify-between gap-1 px-4 py-2 sm:gap-3 sm:px-6 lg:px-8"
      >
        <div className="flex items-center gap-3 min-w-0">
          <Link to="/" className="shrink-0">
            <span className="sm:hidden">
              <PgMantraaLogo variant="full" size="sm" />
            </span>
            <span className="hidden sm:inline-flex">
              <PgMantraaLogo variant="full" size="md" />
            </span>
          </Link>
          {rightMeta && (
            <span className="hidden truncate border-l border-slate-200/80 pl-3 text-xs font-medium text-slate-500 md:inline dark:border-slate-700/80 dark:text-slate-400">
              {rightMeta}
            </span>
          )}
        </div>

        <nav
          aria-label="Primary Navigation"
          className="hidden lg:flex items-center gap-1 rounded-full border border-emerald-950/10 bg-white/65 px-2 py-1 text-[13px] font-semibold text-slate-600 shadow-2xs backdrop-blur-md dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300"
        >
          {navItems.map((item) => {
            const active =
              item.href === '/'
                ? location.pathname === '/'
                : location.pathname.startsWith(item.href);
            return (
              <Link
                key={item.label}
                to={item.href}
                className={`rounded-full px-3.5 py-1.5 transition-all ${
                  active
                    ? 'bg-emerald-500/15 text-[#065F46] shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] dark:bg-emerald-500/20 dark:text-emerald-300'
                    : 'hover:bg-white/80 hover:text-[#065F46] dark:hover:bg-white/[0.06] dark:hover:text-emerald-300'
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <LanguageSwitcher compact variant="segmented" />
          <button
            type="button"
            onClick={toggleSnow}
            aria-label={snowEnabled ? 'Disable seasonal snow effect' : 'Enable seasonal snow effect'}
            title={snowEnabled ? 'Turn off Winter Snow' : 'Seasonal Snow Mode'}
            className={`hidden sm:inline-flex h-9 w-9 items-center justify-center rounded-full border transition-colors ${
              snowEnabled
                ? 'border-cyan-500/60 bg-cyan-500/10 text-cyan-600 dark:border-cyan-400/50 dark:bg-cyan-500/15 dark:text-cyan-300'
                : 'border-slate-200/90 bg-white/90 text-slate-500 hover:border-cyan-400/40 hover:text-cyan-600 dark:border-slate-800 dark:bg-slate-900/90 dark:text-slate-400 dark:hover:text-cyan-300'
            }`}
          >
            <Snowflake className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={toggleDarkMode}
            aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            className="hidden sm:inline-flex h-9 w-9 items-center justify-center rounded-full border border-slate-200/90 bg-white/90 text-slate-600 transition-colors hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-800 dark:bg-slate-900/90 dark:text-slate-300 dark:hover:text-emerald-400"
          >
            {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          {user ? (
            <button
              type="button"
              onClick={() => navigate(user.role === 'TENANT' ? '/tenant' : user.role === 'ADMIN' ? '/platform-admin' : '/dashboard')}
              className="hidden sm:inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#065F46] px-4 py-1.5 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] transition-colors hover:bg-[#064E3B] whitespace-nowrap"
            >
              <span>Open Portal</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          ) : (
            <>
              <Link
                to="/login"
                className="pg-btn-secondary hidden min-h-[38px] rounded-full px-4 py-1.5 text-xs whitespace-nowrap sm:inline-flex"
              >
                Login
              </Link>
              {ctaTarget.startsWith('/#') || ctaTarget.startsWith('/') ? (
                <Link
                  to={ctaTarget}
                  className="pg-btn-primary hidden sm:inline-flex min-h-[38px] rounded-full px-4 py-1.5 text-xs whitespace-nowrap"
                >
                  <span>{ctaText}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              ) : (
                <a
                  href={ctaTarget}
                  className="pg-btn-primary hidden sm:inline-flex min-h-[38px] rounded-full px-4 py-1.5 text-xs whitespace-nowrap"
                >
                  <span>{ctaText}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </a>
              )}
            </>
          )}

          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={mobileMenuOpen}
            className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-200 text-slate-700 hover:bg-slate-100 lg:hidden dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {mobileMenuOpen && (
        <div className="mx-auto mt-2 max-w-7xl rounded-2xl border border-white/80 bg-white/85 p-4 shadow-xl backdrop-blur-xl lg:hidden dark:border-white/15 dark:bg-[#081224]/88">
          <nav aria-label="Mobile Navigation" className="flex flex-col gap-1">
            {navItems.map((item) =>
              item.isRoute ? (
                <Link
                  key={item.label}
                  to={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="rounded-xl px-3.5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-emerald-50/70 hover:text-[#065F46] dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  {item.label}
                </Link>
              ) : (
                <a
                  key={item.label}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="rounded-xl px-3.5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-emerald-50/70 hover:text-[#065F46] dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  {item.label}
                </a>
              )
            )}
            <div className="mt-2 flex items-center justify-between border-t border-slate-100 pt-3 dark:border-slate-800">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Appearance</span>
              <button
                type="button"
                onClick={toggleDarkMode}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
              >
                {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                <span>{darkMode ? 'Light' : 'Dark'}</span>
              </button>
            </div>
            {user ? (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  navigate(user.role === 'TENANT' ? '/tenant' : user.role === 'ADMIN' ? '/platform-admin' : '/dashboard');
                }}
                className="mt-2 min-h-[44px] w-full rounded-xl bg-[#065F46] px-4 py-2.5 text-sm font-semibold text-white"
              >
                Open Portal
              </button>
            ) : (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <Link
                  to="/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-200 px-3 text-sm font-semibold dark:border-slate-700"
                >
                  Login
                </Link>
                {ctaTarget.startsWith('/') ? (
                  <Link
                    to={ctaTarget}
                    onClick={() => setMobileMenuOpen(false)}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#065F46] px-3 text-sm font-semibold text-white"
                  >
                    {ctaText}
                  </Link>
                ) : (
                  <a
                    href={ctaTarget}
                    onClick={() => setMobileMenuOpen(false)}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#065F46] px-3 text-sm font-semibold text-white"
                  >
                    {ctaText}
                  </a>
                )}
              </div>
            )}
          </nav>
        </div>
      )}
    </header>
  );
}
