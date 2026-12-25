import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Building2,
  ChevronDown,
  History,
  Info,
  Layers,
  LogOut,
  Mail,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
  Tag,
  UserCheck,
  UserPlus,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { PgMantraaLogo } from '../brand/PgMantraaLogo';
import { SeoHead } from '../seo/SeoHead';
import { useAccessibleDialog } from '../ui/useAccessibleDialog';

export type PlatformAdminSection =
  | 'organizations'
  | 'directoryHostels'
  | 'pricing'
  | 'coupons'
  | 'leads'
  | 'overview'
  | 'audit'
  | 'invitations'
  | 'notificationPricing'
  | 'integrations'
  | 'about';

export interface PlatformAdminNavItem {
  id: PlatformAdminSection;
  to: string;
  label: string;
  shortLabel: string;
  description: string;
  group: 'core' | 'billing' | 'operations';
  icon: typeof Building2;
}

export const PLATFORM_ADMIN_NAV_ITEMS: readonly PlatformAdminNavItem[] = [
  {
    id: 'organizations',
    to: '/platform-admin',
    label: 'Organizations',
    shortLabel: 'Orgs',
    description: 'Hostel directory & provisioning',
    group: 'core',
    icon: Building2,
  },
  {
    id: 'directoryHostels',
    to: '/platform-admin/directory-hostels',
    label: 'Area Directory Hostels',
    shortLabel: 'Directory',
    description: 'Seed local hostels & handover links',
    group: 'core',
    icon: Building2,
  },
  {
    id: 'overview',
    to: '/platform-admin/business',
    label: 'Business overview',
    shortLabel: 'Overview',
    description: 'Revenue, occupancy & metrics',
    group: 'core',
    icon: BarChart3,
  },
  {
    id: 'leads',
    to: '/platform-admin/leads',
    label: 'Account requests',
    shortLabel: 'Requests',
    description: 'Listing & software owner approvals',
    group: 'core',
    icon: UserPlus,
  },
  {
    id: 'pricing',
    to: '/platform-admin/pricing',
    label: 'Pricing Catalog',
    shortLabel: 'Pricing',
    description: 'Plans, drafts & OTP publishing',
    group: 'billing',
    icon: Layers,
  },
  {
    id: 'coupons',
    to: '/platform-admin/coupons',
    label: 'Coupons',
    shortLabel: 'Coupons',
    description: 'Promo codes & org discounts',
    group: 'billing',
    icon: Tag,
  },
  {
    id: 'notificationPricing',
    to: '/platform-admin/notification-pricing',
    label: 'Notification pricing',
    shortLabel: 'Wallet/Rates',
    description: 'Message rates & wallet ledger',
    group: 'billing',
    icon: Wallet,
  },
  {
    id: 'invitations',
    to: '/platform-admin/invitations',
    label: 'Owner invitations',
    shortLabel: 'Invites',
    description: 'Track, resend & revoke invites',
    group: 'operations',
    icon: Mail,
  },
  {
    id: 'audit',
    to: '/platform-admin/audit',
    label: 'Audit history',
    shortLabel: 'Audit',
    description: 'Search redacted admin logs',
    group: 'operations',
    icon: History,
  },
  {
    id: 'integrations',
    to: '/platform-admin/integrations',
    label: 'Integrations health',
    shortLabel: 'Health',
    description: 'Resend, WhatsApp & Razorpay',
    group: 'operations',
    icon: Activity,
  },
  {
    id: 'about',
    to: '/platform-admin/about',
    label: 'About PGMantra',
    shortLabel: 'About',
    description: 'Product features & overview',
    group: 'operations',
    icon: Info,
  },
];

const BOTTOM_PRIMARY_IDS = new Set<PlatformAdminSection>(['organizations', 'overview', 'leads']);
const SIDEBAR_STORAGE_KEY = 'pgmantra_admin_sidebar_collapsed';

const NAV_GROUPS: Array<{ key: PlatformAdminNavItem['group']; label: string }> = [
  { key: 'core', label: 'Core Workspace' },
  { key: 'billing', label: 'Pricing & Billing' },
  { key: 'operations', label: 'Governance & Health' },
];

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
  const location = useLocation();

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [moreOpen, setMoreOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);

  const moreDialogRef = useAccessibleDialog(moreOpen, false, () => setMoreOpen(false));
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMoreOpen(false);
    setAccountMenuOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    const onDocClick = (event: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(event.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAccountMenuOpen(false);
        setMoreOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const toggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0');
        } catch {
          // Ignore storage restrictions
        }
      }
      return next;
    });
  };

  const handleLogout = async () => {
    setMoreOpen(false);
    setAccountMenuOpen(false);
    await logout();
    navigate('/login', { replace: true });
  };

  const handleSectionClick = (
    event: React.MouseEvent<HTMLAnchorElement>,
    section: PlatformAdminSection
  ) => {
    if (onBeforeNavigateSection && !onBeforeNavigateSection(section)) {
      event.preventDefault();
      setMoreOpen(false);
      return;
    }
    setMoreOpen(false);
  };

  const isBottomMoreActive = !BOTTOM_PRIMARY_IDS.has(activeSection);
  const primaryBottomItems = PLATFORM_ADMIN_NAV_ITEMS.filter((item) =>
    BOTTOM_PRIMARY_IDS.has(item.id)
  );
  const secondaryMoreItems = PLATFORM_ADMIN_NAV_ITEMS.filter(
    (item) => !BOTTOM_PRIMARY_IDS.has(item.id)
  );

  const initials = (user?.name || 'PA')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  return (
    <div className="flex min-h-screen overflow-x-clip bg-[#F8FAFC] text-slate-900 dark:bg-[#030712] dark:text-slate-100">
      <SeoHead
        title={`${title} | PGMantra Platform Admin`}
        description="PGMantra platform administration workspace."
        robots="noindex,nofollow"
      />

      {/* Desktop Collapsible Sidebar */}
      <aside
        aria-label="Platform administration sidebar"
        className={`hidden shrink-0 border-r border-slate-200/90 bg-white transition-[width] duration-200 md:sticky md:top-0 md:flex md:h-screen md:flex-col dark:border-slate-800 dark:bg-[#0E1A24] ${
          sidebarCollapsed ? 'w-[76px]' : 'w-64'
        }`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-200/70 px-3 py-4 dark:border-slate-800">
          {sidebarCollapsed ? (
            <Link to="/platform-admin" aria-label="PGMantra Platform Home" className="mx-auto inline-flex">
              <PgMantraaLogo variant="icon-only" size="sm" />
            </Link>
          ) : (
            <Link to="/platform-admin" className="inline-flex min-w-0 items-center gap-2 pl-1">
              <PgMantraaLogo variant="full" size="sm" />
              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-300">
                Admin
              </span>
            </Link>
          )}
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 md:inline-flex dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
            ) : (
              <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>

        {user && !sidebarCollapsed && (
          <div className="mx-3 mt-3 rounded-xl border border-slate-200/80 bg-[#FAFCFB] px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950">
            <div className="flex items-center gap-2">
              <UserCheck className="h-3.5 w-3.5 shrink-0 text-[#065F46] dark:text-emerald-400" aria-hidden="true" />
              <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                {user.name}
              </p>
            </div>
            <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
              {user.email}
            </p>
          </div>
        )}

        <nav
          aria-label="Platform administration sections"
          className="flex-1 space-y-4 overflow-y-auto px-3 py-4"
        >
          {NAV_GROUPS.map((group) => {
            const items = PLATFORM_ADMIN_NAV_ITEMS.filter((item) => item.group === group.key);
            return (
              <div key={group.key}>
                {!sidebarCollapsed && (
                  <p className="mb-1.5 px-2.5 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                    {group.label}
                  </p>
                )}
                <div className="space-y-1">
                  {items.map((item) => {
                    const Icon = item.icon;
                    const active = activeSection === item.id;
                    return (
                      <Link
                        key={item.id}
                        to={item.to}
                        title={sidebarCollapsed ? item.label : undefined}
                        aria-label={item.label}
                        aria-current={active ? 'page' : undefined}
                        onClick={(e) => handleSectionClick(e, item.id)}
                        className={`flex min-h-[40px] items-center rounded-xl px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                          sidebarCollapsed ? 'justify-center px-2' : 'gap-3'
                        } ${
                          active
                            ? 'bg-emerald-50 font-semibold text-[#065F46] shadow-2xs dark:bg-emerald-950/60 dark:text-emerald-300'
                            : 'text-slate-600 hover:bg-[#FAFCFB] hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100'
                        }`}
                      >
                        <Icon
                          className={`h-4 w-4 shrink-0 ${
                            active ? 'text-[#065F46] dark:text-emerald-400' : ''
                          }`}
                          aria-hidden="true"
                        />
                        {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                      </Link>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        <div className="space-y-1.5 border-t border-slate-200 p-3 dark:border-slate-800">
          <button
            type="button"
            onClick={toggleDarkMode}
            title={darkMode ? 'Light Appearance' : 'Dark Appearance'}
            aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            className={`flex min-h-[40px] w-full items-center rounded-xl px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 ${
              sidebarCollapsed ? 'justify-center px-2' : 'gap-3'
            }`}
          >
            {darkMode ? (
              <Sun className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <Moon className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            {!sidebarCollapsed && (
              <span>{darkMode ? 'Light Appearance' : 'Dark Appearance'}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => void handleLogout()}
            title="Sign out"
            aria-label="Sign out"
            className={`flex min-h-[40px] w-full items-center rounded-xl px-3 py-2 text-sm font-medium text-slate-600 hover:bg-red-50 hover:text-red-700 dark:text-slate-400 dark:hover:bg-red-950/40 dark:hover:text-red-400 ${
              sidebarCollapsed ? 'justify-center px-2' : 'gap-3'
            }`}
          >
            <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
            {!sidebarCollapsed && <span>Sign out</span>}
          </button>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-[#F8FAFC]/90 px-4 py-3 backdrop-blur-md sm:px-6 dark:border-slate-800/80 dark:bg-[#07111A]/90">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="mb-0.5 flex items-center gap-2 md:hidden">
                <PgMantraaLogo variant="icon-only" size="sm" />
                <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-300">
                  Platform Admin
                </span>
              </div>
              <h1 className="font-display truncate text-lg font-bold tracking-tight text-slate-900 sm:text-2xl dark:text-white">
                {title}
              </h1>
              {subtitle && (
                <p className="mt-0.5 hidden truncate text-xs text-slate-600 sm:block dark:text-slate-400">
                  {subtitle}
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={toggleDarkMode}
                aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 md:hidden dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {darkMode ? (
                  <Sun className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Moon className="h-4 w-4" aria-hidden="true" />
                )}
              </button>

              <div className="relative" ref={accountMenuRef}>
                <button
                  type="button"
                  onClick={() => setAccountMenuOpen((open) => !open)}
                  aria-label="Open platform admin menu"
                  aria-expanded={accountMenuOpen}
                  aria-haspopup="menu"
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-[11px] font-bold text-[#065F46] dark:bg-emerald-950 dark:text-emerald-300">
                    {initials}
                  </span>
                  <span className="hidden max-w-[120px] truncate sm:inline">
                    {user?.name || 'Platform Admin'}
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                </button>

                {accountMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 z-30 mt-2 w-56 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-800 dark:bg-slate-900"
                  >
                    {user && (
                      <div className="border-b border-slate-100 px-3 py-2 dark:border-slate-800">
                        <p className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                          {user.name}
                        </p>
                        <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                          {user.email}
                        </p>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        toggleDarkMode();
                      }}
                      className="mt-1 flex min-h-[40px] w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      {darkMode ? (
                        <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>{darkMode ? 'Light Appearance' : 'Dark Appearance'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleLogout()}
                      className="mt-1 flex min-h-[40px] w-full items-center gap-2 rounded-lg border-t border-slate-100 px-3 py-2 text-xs font-medium text-red-600 hover:bg-red-50 dark:border-slate-800 dark:text-red-400 dark:hover:bg-red-950/40"
                    >
                      <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Sign out</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
          {subtitle && (
            <p className="mt-1 text-xs text-slate-600 sm:hidden dark:text-slate-400">{subtitle}</p>
          )}
        </header>

        <main className="mx-auto w-full max-w-7xl min-w-0 flex-1 p-4 pb-24 sm:p-6 sm:pb-24 md:pb-8 lg:p-8">
          {children}
        </main>
      </div>

      {/* Mobile Secondary Navigation Drawer (Bottom Sheet) */}
      {moreOpen && (
        <div
          ref={moreDialogRef}
          tabIndex={-1}
          className="fixed inset-0 z-40 flex items-end justify-center md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="More platform admin sections"
        >
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMoreOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-50 w-full max-w-lg rounded-t-2xl border-t border-slate-200 bg-white pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
              <div className="min-w-0">
                <p className="font-display truncate text-base font-bold text-slate-900 dark:text-white">
                  PGMantra Platform
                </p>
                {user && (
                  <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                    {user.name} · {user.email}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                aria-label="Close more admin sections"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="max-h-[68dvh] overflow-y-auto px-4 py-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {secondaryMoreItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeSection === item.id;
                  return (
                    <Link
                      key={item.id}
                      to={item.to}
                      aria-current={active ? 'page' : undefined}
                      onClick={(e) => handleSectionClick(e, item.id)}
                      className={`flex min-h-[54px] items-center gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                        active
                          ? 'border-emerald-600 bg-emerald-50 text-[#065F46] dark:border-emerald-500 dark:bg-emerald-950/50 dark:text-emerald-200'
                          : 'border-slate-200 bg-[#FAFCFB] text-slate-800 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-200 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Icon className="h-5 w-5 shrink-0 text-[#065F46] dark:text-emerald-400" aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold leading-tight">{item.label}</p>
                        <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                          {item.description}
                        </p>
                      </div>
                    </Link>
                  );
                })}
              </div>

              <div className="mt-4 space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
                <button
                  type="button"
                  onClick={toggleDarkMode}
                  className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <span className="flex items-center gap-2.5">
                    {darkMode ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
                    <span>{darkMode ? 'Light Appearance' : 'Dark Appearance'}</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="flex min-h-[48px] w-full items-center gap-2.5 rounded-xl border border-red-200 bg-red-50/60 px-3.5 py-2.5 text-sm font-semibold text-red-700 hover:bg-red-100 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-400"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  <span>Sign out</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Fixed Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Platform admin bottom navigation"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden dark:border-slate-800 dark:bg-[#0E1A24]/95"
      >
        <div className="grid grid-cols-4">
          {primaryBottomItems.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id && !moreOpen;
            return (
              <Link
                key={item.id}
                to={item.to}
                aria-current={active ? 'page' : undefined}
                onClick={(e) => handleSectionClick(e, item.id)}
                className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] font-semibold transition-colors ${
                  active
                    ? 'text-[#065F46] dark:text-emerald-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <span
                  className={`h-0.5 w-8 rounded-full ${
                    active ? 'bg-[#065F46] dark:bg-emerald-400' : 'bg-transparent'
                  }`}
                />
                <Icon className="mt-0.5 h-5 w-5" aria-hidden="true" />
                <span className="truncate">{item.shortLabel}</span>
              </Link>
            );
          })}

          <button
            type="button"
            onClick={() => setMoreOpen((prev) => !prev)}
            aria-expanded={moreOpen}
            aria-label="Open more platform admin sections"
            className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] font-semibold transition-colors ${
              moreOpen || isBottomMoreActive
                ? 'text-[#065F46] dark:text-emerald-400'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
            }`}
          >
            <span
              className={`h-0.5 w-8 rounded-full ${
                moreOpen || isBottomMoreActive
                  ? 'bg-[#065F46] dark:bg-emerald-400'
                  : 'bg-transparent'
              }`}
            />
            <MoreHorizontal className="mt-0.5 h-5 w-5" aria-hidden="true" />
            <span>More</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
