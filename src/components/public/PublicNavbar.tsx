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

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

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
    <header className="sticky top-0 z-50 w-full border-b border-slate-200/80 bg-white/85 backdrop-blur-xl dark:border-white/10 dark:bg-[#030712]/85">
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
          className="hidden lg:flex items-center gap-1 rounded-full border border-slate-200/80 bg-slate-100/75 px-1.5 py-1 text-[13px] font-semibold text-slate-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300"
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
                    ? 'bg-white text-[#065F46] shadow-xs dark:bg-emerald-500/20 dark:text-emerald-400'
                    : 'hover:bg-white/75 hover:text-slate-900 dark:hover:bg-white/[0.06] dark:hover:text-white'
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
                ? 'border-emerald-400/60 bg-emerald-500/12 text-cyan-700 dark:border-emerald-400/50 dark:bg-emerald-500/15 dark:text-emerald-400'
                : 'border-slate-200/90 bg-white/90 text-slate-500 hover:border-emerald-400/50 hover:text-cyan-700 dark:border-slate-800 dark:bg-[#0B1220] dark:text-slate-400 dark:hover:text-emerald-400'
            }`}
          >
            <Snowflake className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={toggleDarkMode}
            aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            className="hidden sm:inline-flex h-9 w-9 items-center justify-center rounded-full border border-slate-200/90 bg-white/90 text-slate-600 transition-colors hover:border-emerald-500/45 hover:text-[#065F46] dark:border-slate-800 dark:bg-[#0B1220] dark:text-slate-300 dark:hover:text-emerald-400"
          >
            {darkMode ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
          </button>

          {user ? (
            <button
              type="button"
              onClick={() => navigate(user.role === 'TENANT' ? '/tenant' : user.role === 'ADMIN' ? '/platform-admin' : '/dashboard')}
              className="pg-btn-primary hidden min-h-[38px] rounded-full px-4 py-1.5 text-xs whitespace-nowrap sm:inline-flex"
            >
              <span>Open Portal</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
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
        <div className="pg-modal-panel mx-auto mt-2 max-h-[78vh] max-w-7xl overflow-y-auto rounded-2xl border border-slate-200 bg-white/95 p-4 shadow-xl backdrop-blur-xl lg:hidden dark:border-white/15 dark:bg-[#0B1220]/95">
          <nav aria-label="Mobile Navigation" className="flex flex-col gap-1">
            {navItems.map((item) =>
              item.isRoute ? (
                <Link
                  key={item.label}
                  to={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="rounded-xl px-3.5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-100 hover:text-[#065F46] dark:text-slate-200 dark:hover:bg-slate-800/80 dark:hover:text-emerald-400"
                >
                  {item.label}
                </Link>
              ) : (
                <a
                  key={item.label}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="rounded-xl px-3.5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-100 hover:text-[#065F46] dark:text-slate-200 dark:hover:bg-slate-800/80 dark:hover:text-emerald-400"
                >
                  {item.label}
                </a>
              )
            )}
            <div className="mt-2 flex items-center justify-between border-t border-slate-100 pt-3 dark:border-slate-800">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Appearance</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={toggleSnow}
                  className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold ${
                    snowEnabled
                      ? 'border-emerald-400/50 bg-emerald-500/12 text-cyan-700 dark:text-emerald-400'
                      : 'border-slate-200 text-slate-700 dark:border-slate-700 dark:text-slate-200'
                  }`}
                >
                  <Snowflake className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Snow</span>
                </button>
                <button
                  type="button"
                  onClick={toggleDarkMode}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
                >
                  {darkMode ? <Sun className="h-3.5 w-3.5" aria-hidden="true" /> : <Moon className="h-3.5 w-3.5" aria-hidden="true" />}
                  <span>{darkMode ? 'Light' : 'Dark'}</span>
                </button>
              </div>
            </div>
            {user ? (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  navigate(user.role === 'TENANT' ? '/tenant' : user.role === 'ADMIN' ? '/platform-admin' : '/dashboard');
                }}
                className="pg-btn-primary mt-2 min-h-[44px] w-full rounded-xl px-4 py-2.5 text-sm"
              >
                Open Portal
              </button>
            ) : (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <Link
                  to="/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="pg-btn-secondary min-h-[44px] rounded-xl px-3 text-sm"
                >
                  Login
                </Link>
                {ctaTarget.startsWith('/') ? (
                  <Link
                    to={ctaTarget}
                    onClick={() => setMobileMenuOpen(false)}
                    className="pg-btn-primary min-h-[44px] rounded-xl px-3 text-sm"
                  >
                    {ctaText}
                  </Link>
                ) : (
                  <a
                    href={ctaTarget}
                    onClick={() => setMobileMenuOpen(false)}
                    className="pg-btn-primary min-h-[44px] rounded-xl px-3 text-sm"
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
