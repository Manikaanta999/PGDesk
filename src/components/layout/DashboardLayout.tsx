import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  BedDouble,
  Building2,
  ChevronDown,
  CreditCard,
  HelpCircle,
  History,
  Home,
  ImagePlus,
  Inbox,
  Info,
  LayoutDashboard,
  LogOut,
  Megaphone,
  MessageSquareWarning,
  Moon,
  MoreHorizontal,
  Receipt,
  Settings,
  ShieldCheck,
  Sun,
  User,
  Wallet,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { PgMantraaLogo } from '../brand/PgMantraaLogo';
import { FestivalAmbientLayer } from '../common/FestivalAmbientLayer';
import { SeoHead } from '../seo/SeoHead';
import { AuthorizedImage } from '../ui/AuthorizedImage';
import { LanguageSwitcher } from '../ui/LanguageSwitcher';
import { useAccessibleDialog } from '../ui/useAccessibleDialog';

interface DashboardLayoutProps {
  title: string;
  mobileTitle?: string;
  breadcrumb?: string;
  hideBreadcrumbOnMobile?: boolean;
  actions?: React.ReactNode;
  inlineHeaderControl?: React.ReactNode;
  hideActionsOnMobile?: boolean;
  notificationUnreadCount?: number;
  notificationBellAriaLabel?: string;
  onNotificationBellClick?: () => void;
  studentsBadgeCount?: number;
  rentBadgeCount?: number;
  moreBadgeCount?: number;
  children: React.ReactNode;
}

const NAV_ITEMS = [
  { id: 'dashboard', to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'hostels', to: '/dashboard/properties', label: 'My Hostels & Listing', icon: Building2 },
  { id: 'students', to: '/dashboard/tenants', label: 'Students', icon: Users },
  { id: 'rooms', to: '/dashboard/properties?tab=rooms', label: 'Rooms & Beds', icon: BedDouble },
  { id: 'billing', to: '/dashboard/billing', label: 'Rent & Payments', icon: CreditCard },
  { id: 'subscription-billing', to: '/dashboard/subscription-billing', label: 'Subscription Billing', icon: CreditCard },
  { id: 'notification-billing', to: '/dashboard/notification-billing', label: 'Message Wallet', icon: Wallet },
  { id: 'inbox', to: '/dashboard/inbox', label: 'Inbox', icon: Bell },
  { id: 'expenses', to: '/dashboard/expenses', label: 'Income & Expenses', icon: Receipt },
  { id: 'complaints', to: '/dashboard/complaints', label: 'Complaints', icon: MessageSquareWarning },
  { id: 'leads', to: '/dashboard/leads', label: 'Room Enquiries', icon: Inbox },
  { id: 'notices', to: '/dashboard/notices', label: 'Notices', icon: Megaphone },
  { id: 'logbook', to: '/dashboard/logbook', label: 'Activity Logbook', icon: History },
  { id: 'settings', to: '/dashboard/settings', label: 'Settings', icon: Settings },
  { id: 'about', to: '/dashboard/about', label: 'About PGMantra', icon: Info },
] as const;

const CORE_NAV_IDS = new Set(['dashboard', 'hostels', 'students', 'rooms', 'billing', 'complaints']);

export interface MoreMenuItem {
  id: (typeof NAV_ITEMS)[number]['id'] | 'reports' | 'help' | 'edit-listing';
  to: string;
  label: string;
  sub: string;
  icon: typeof Building2;
  ownerOnly?: boolean;
}

export const MORE_MENU_ITEMS: readonly MoreMenuItem[] = [
  { id: 'hostels', to: '/dashboard/properties', label: 'Hostels & Listing', sub: 'Public listing, photos, video & rooms', icon: Building2 },
  {
    id: 'edit-listing',
    to: '/dashboard/properties?editPublic=1',
    label: 'Edit Listing & Media',
    sub: 'Photos, walkthrough video & GPS pin',
    icon: ImagePlus,
    ownerOnly: true,
  },
  {
    id: 'rooms',
    to: '/dashboard/properties?tab=rooms',
    label: 'Manage Rooms',
    sub: 'Check empty & occupied beds',
    icon: BedDouble,
  },
  {
    id: 'subscription-billing',
    to: '/dashboard/subscription-billing',
    label: 'Subscription Billing',
    sub: 'Plan, invoices & payment status',
    icon: CreditCard,
    ownerOnly: true,
  },
  {
    id: 'notification-billing',
    to: '/dashboard/notification-billing',
    label: 'Message Wallet',
    sub: 'WhatsApp & email credits',
    icon: Wallet,
    ownerOnly: true,
  },
  {
    id: 'inbox',
    to: '/dashboard/inbox',
    label: 'Inbox',
    sub: 'Alerts & notification feed',
    icon: Bell,
  },
  { id: 'expenses', to: '/dashboard/expenses', label: 'Detailed Expenses', sub: 'Log bills, staff & upkeep', icon: Receipt },
  {
    id: 'complaints',
    to: '/dashboard/complaints?status=OPEN',
    label: 'Check Complaints',
    sub: 'Track & resolve open issues',
    icon: MessageSquareWarning,
  },
  { id: 'leads', to: '/dashboard/leads', label: 'Enquiries', sub: 'Follow up on room calls', icon: Inbox },
  { id: 'notices', to: '/dashboard/notices', label: 'Notices', sub: 'Post updates to students', icon: Megaphone },
  {
    id: 'logbook',
    to: '/dashboard/logbook',
    label: 'Activity Logbook',
    sub: 'Audit trail & daily shift notes',
    icon: History,
  },
  {
    id: 'reports',
    to: '/dashboard/expenses#monthly-pnl',
    label: 'Monthly Reports',
    sub: 'Monthly income & profit',
    icon: BarChart3,
  },
  { id: 'settings', to: '/dashboard/settings', label: 'Settings', sub: 'UPI, rent rules & account', icon: Settings },
  { id: 'help', to: '/dashboard/settings?tab=help', label: 'Help', sub: 'How to use PGMantra', icon: HelpCircle },
  { id: 'about', to: '/dashboard/about', label: 'About PGMantra', sub: 'Product features & overview', icon: Info },
];

export function getVisibleMoreMenuItems(role: string | undefined): readonly MoreMenuItem[] {
  return MORE_MENU_ITEMS.filter((item) => !item.ownerOnly || role === 'OWNER');
}

export function DashboardLayout({
  title,
  mobileTitle,
  breadcrumb,
  hideBreadcrumbOnMobile = false,
  actions,
  inlineHeaderControl,
  hideActionsOnMobile = false,
  notificationUnreadCount = 0,
  notificationBellAriaLabel,
  onNotificationBellClick,
  studentsBadgeCount = 0,
  rentBadgeCount = 0,
  moreBadgeCount = 0,
  children,
}: DashboardLayoutProps) {
  const { user, organization, darkMode, toggleDarkMode, logout } = useAuth();
  const [moreOpen, setMoreOpen] = useState(false);
  const [desktopMoreOpen, setDesktopMoreOpen] = useState(false);
  const moreDialogRef = useAccessibleDialog(moreOpen, false, () => setMoreOpen(false));
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const mobileAccountMenuRef = useRef<HTMLDivElement | null>(null);
  const desktopAccountMenuRef = useRef<HTMLDivElement | null>(null);
  const desktopMoreRef = useRef<HTMLDivElement | null>(null);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    setMoreOpen(false);
    setDesktopMoreOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    const onDocClick = (e: Event) => {
      const target = e.target as Node;
      const inMobile = mobileAccountMenuRef.current?.contains(target);
      const inDesktop = desktopAccountMenuRef.current?.contains(target);
      const inMore = desktopMoreRef.current?.contains(target);
      if (!inMobile && !inDesktop) {
        setAccountMenuOpen(false);
      }
      if (!inMore) setDesktopMoreOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAccountMenuOpen(false);
        setMoreOpen(false);
        setDesktopMoreOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDocClick);
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onDocClick);
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const handleLogout = async () => {
    setAccountMenuOpen(false);
    setMoreOpen(false);
    await logout();
    navigate('/login');
  };

  const isNavItemActive = (id: (typeof NAV_ITEMS)[number]['id'] | 'reports' | 'help' | 'edit-listing') => {
    const path = location.pathname;
    const params = new URLSearchParams(location.search);
    const tab = params.get('tab');
    switch (id) {
      case 'dashboard':
        return path === '/dashboard';
      case 'hostels':
        return path === '/dashboard/properties' && tab !== 'rooms' && params.get('editPublic') !== '1';
      case 'edit-listing':
        return path === '/dashboard/properties' && params.get('editPublic') === '1';
      case 'rooms':
        return path === '/dashboard/properties' && tab === 'rooms';
      case 'students':
        return path.startsWith('/dashboard/tenants');
      case 'billing':
        return path.startsWith('/dashboard/billing');
      case 'subscription-billing':
        return path.startsWith('/dashboard/subscription-billing');
      case 'notification-billing':
        return path.startsWith('/dashboard/notification-billing');
      case 'inbox':
        return path.startsWith('/dashboard/inbox');
      case 'expenses':
        return path.startsWith('/dashboard/expenses') && location.hash !== '#monthly-pnl';
      case 'reports':
        return path.startsWith('/dashboard/expenses') && location.hash === '#monthly-pnl';
      case 'complaints':
        return path.startsWith('/dashboard/complaints');
      case 'leads':
        return path.startsWith('/dashboard/leads');
      case 'notices':
        return path.startsWith('/dashboard/notices');
      case 'settings':
        return path.startsWith('/dashboard/settings') && tab !== 'help';
      case 'help':
        return path.startsWith('/dashboard/settings') && tab === 'help';
      case 'about':
        return path.startsWith('/dashboard/about');
    }
  };

  const isBottomHome = isNavItemActive('dashboard');
  const isBottomStudents = isNavItemActive('students');
  const isBottomRent = isNavItemActive('billing');
  const isBottomMore = !isBottomHome && !isBottomStudents && !isBottomRent;
  const isMoreActive = !NAV_ITEMS.filter((item) => CORE_NAV_IDS.has(item.id)).some((item) =>
    isNavItemActive(item.id)
  );

  const initials = (user?.name || 'O')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  return (
    <div className="pg-canvas-grid flex min-h-screen overflow-x-clip text-slate-900 dark:text-slate-100">
      <SeoHead
        title={`${title} | PGMantra`}
        description="PGMantra owner and warden hostel dashboard."
        robots="noindex,nofollow"
      />
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-200/80 md:sticky md:top-0 md:h-screen md:overflow-y-auto md:block dark:border-white/10">
          <div className="min-h-screen bg-white/90 px-4 py-5 backdrop-blur-xl dark:bg-[#030712]/92">
            <div>
              <div className="flex items-center justify-between px-2 pb-5">
                <Link to="/" className="inline-flex">
                  <PgMantraaLogo variant="full" size="sm" />
                </Link>
              </div>

              <div className="mb-4 rounded-xl border border-slate-200/80 bg-slate-50/90 px-3 py-2.5 dark:border-slate-800/80 dark:bg-[#0B1220]">
                <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {organization?.name || 'Hostel Register'}
                </p>
                <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-slate-500 dark:text-slate-400">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                  <span className="truncate">
                    {user?.name} · {user?.role === 'OWNER' ? 'Owner' : 'Manager'}
                  </span>
                </p>
              </div>

              <nav aria-label="Dashboard Navigation" className="space-y-1">
                {NAV_ITEMS.filter((item) => CORE_NAV_IDS.has(item.id)).map((item) => {
                  if(item.id==='subscription-billing'&&user?.role!=='OWNER')return null;
                  if(item.id==='notification-billing'&&user?.role!=='OWNER')return null;
                  const Icon = item.icon;
                  const active = isNavItemActive(item.id);
                  return (
                    <Link
                      key={item.id}
                      to={item.to}
                      className={`flex min-h-[42px] items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-emerald-500/12 text-[#065F46] font-semibold dark:bg-emerald-500/20 dark:text-emerald-400'
                          : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
                      }`}
                    >
                      <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-[#065F46] dark:text-emerald-400' : ''}`} />
                      <span className="leading-snug">{item.label}</span>
                    </Link>
                  );
                })}
                <div className="relative mt-2" ref={desktopMoreRef}>
                  <button
                    type="button"
                    aria-expanded={desktopMoreOpen}
                    aria-haspopup="menu"
                    onClick={() => setDesktopMoreOpen((open) => !open)}
                    className={`flex min-h-[42px] w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm font-semibold transition-colors ${
                      desktopMoreOpen || isMoreActive
                        ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-white'
                        : 'text-slate-600 hover:bg-slate-100/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/70 dark:hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <MoreHorizontal className="h-4 w-4 shrink-0" />
                      More / Account
                    </span>
                    <ChevronDown className={`h-4 w-4 transition-transform ${desktopMoreOpen ? 'rotate-180' : ''}`} />
                  </button>
                  {desktopMoreOpen && (
                    <div
                      role="menu"
                      aria-label="More account options"
                      className="pg-modal-panel absolute left-0 top-full z-40 mt-1.5 w-full rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700/80 dark:bg-[#0B1220]"
                    >
                      {getVisibleMoreMenuItems(user?.role)
                        .filter((item) => !CORE_NAV_IDS.has(item.id))
                        .map((item) => {
                          const Icon = item.icon;
                          return (
                            <Link
                              key={item.id}
                              role="menuitem"
                              to={item.to}
                              onClick={() => setDesktopMoreOpen(false)}
                              className={`flex min-h-10 items-center gap-2.5 rounded-lg px-3 py-2 text-sm ${
                                isNavItemActive(item.id)
                                  ? 'bg-emerald-500/12 font-semibold text-[#065F46] dark:bg-emerald-500/20 dark:text-emerald-400'
                                  : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800/70'
                              }`}
                            >
                              <Icon className="h-4 w-4 shrink-0" />
                              {item.label}
                            </Link>
                          );
                        })}
                    </div>
                  )}
                </div>
              </nav>
            </div>

            <div className="mt-8 space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
              <Link
                to="/dashboard/about"
                className={`flex min-h-[40px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  isNavItemActive('about')
                    ? 'bg-emerald-500/12 font-semibold text-[#065F46] dark:bg-emerald-500/20 dark:text-emerald-400'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100'
                }`}
              >
                <Info className="h-4 w-4 shrink-0" />
                <span>About PGMantra</span>
              </Link>
              <button
                type="button"
                onClick={toggleDarkMode}
                className="flex min-h-[40px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              >
                {darkMode ? <Sun className="h-4 w-4 shrink-0" /> : <Moon className="h-4 w-4 shrink-0" />}
                <span>{darkMode ? 'Light Appearance' : 'Dark Appearance'}</span>
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="flex min-h-[40px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 hover:bg-red-50 hover:text-red-700 dark:text-slate-400 dark:hover:bg-red-950/40 dark:hover:text-red-400"
              >
                <LogOut className="h-4 w-4 shrink-0" />
                <span>Logout</span>
              </button>
            </div>
          </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col lg:min-h-0">
        <header className="sticky top-0 z-30 flex flex-col gap-2.5 overflow-hidden border-b border-slate-200/80 bg-white/95 px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-6 sm:py-3 md:backdrop-blur-lg dark:border-white/10 dark:bg-[#030712]/95">
          <FestivalAmbientLayer />
          <div className="relative z-10 flex min-w-0 flex-1 items-center justify-between gap-1.5 sm:gap-2">
            <div className="min-w-0 flex-1">
              {breadcrumb && (
                <p
                  className={`${hideBreadcrumbOnMobile ? 'hidden sm:block ' : ''}truncate text-[11px] font-medium text-slate-600 sm:text-xs dark:text-slate-300`}
                >
                  {breadcrumb}
                </p>
              )}
              <h1 className="font-display truncate text-base font-bold tracking-tight text-slate-900 sm:text-2xl dark:text-white">
                {mobileTitle ? (
                  <>
                    <span className="sm:hidden">{mobileTitle}</span>
                    <span className="hidden sm:inline">{title}</span>
                  </>
                ) : (
                  title
                )}
              </h1>
            </div>

            {/* Mobile single-row controls: optional header control + compact EN / తె + Bell + circular avatar trigger */}
            <div className="flex shrink-0 items-center gap-1.5 sm:hidden">
              {inlineHeaderControl}
              <LanguageSwitcher compact />
              {onNotificationBellClick && (
                <button
                  type="button"
                  onClick={onNotificationBellClick}
                  aria-label={
                    notificationBellAriaLabel ||
                    (notificationUnreadCount > 0
                      ? `Notifications (${notificationUnreadCount} unread)`
                      : 'Notifications')
                  }
                  className="relative inline-flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-white/20 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                >
                  <Bell className="h-4.5 w-4.5" aria-hidden="true" />
                  {notificationUnreadCount > 0 && (
                    <span
                      aria-hidden="true"
                      data-testid="header-bell-badge"
                      className="absolute right-1 top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 font-mono text-[9px] font-bold leading-none text-white shadow-xs"
                    >
                      {notificationUnreadCount > 9 ? '9+' : notificationUnreadCount}
                    </span>
                  )}
                </button>
              )}
              <div className="relative" ref={mobileAccountMenuRef}>
                <button
                  type="button"
                  onClick={() => setAccountMenuOpen((o) => !o)}
                  aria-label="Open account menu"
                  aria-expanded={accountMenuOpen}
                  aria-haspopup="menu"
                  data-testid="mobile-avatar-trigger"
                  className="flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center overflow-hidden rounded-full bg-emerald-500/15 text-xs font-bold text-[#065F46] ring-1 ring-emerald-500/30 transition-colors hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:bg-emerald-500/20 dark:text-emerald-300 dark:ring-emerald-400/30"
                >
                  <AuthorizedImage
                    src={user?.photoUrl}
                    alt={user?.name || 'User'}
                    className="h-full w-full object-cover"
                    fallback={<span>{initials}</span>}
                  />
                </button>
                {accountMenuOpen && (
                  <div
                    role="menu"
                    data-testid="mobile-account-dropdown"
                    className="pg-modal-panel absolute right-0 top-full z-50 mt-2 w-64 max-w-[calc(100vw-1.5rem)] rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-800 dark:bg-[#0B1220]"
                  >
                    <div className="border-b border-slate-100 px-3 py-2 dark:border-slate-800">
                      <p className="truncate text-xs font-semibold text-slate-900 dark:text-white">{user?.name}</p>
                      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">{user?.email}</p>
                    </div>
                    <Link
                      to="/dashboard/settings?tab=account"
                      onClick={() => setAccountMenuOpen(false)}
                      className="mt-1 flex min-h-[44px] items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <Settings className="h-3.5 w-3.5" />
                      <span>Account Settings</span>
                    </Link>
                    <Link
                      to="/dashboard/settings?tab=security"
                      onClick={() => setAccountMenuOpen(false)}
                      className="flex min-h-[44px] items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      <span>Security</span>
                    </Link>
                    <Link
                      to="/dashboard/settings?tab=hostel"
                      onClick={() => setAccountMenuOpen(false)}
                      className="flex min-h-[44px] items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <Building2 className="h-3.5 w-3.5" />
                      <span>Hostel Settings</span>
                    </Link>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="mt-1 flex min-h-[44px] w-full items-center gap-2 rounded-lg border-t border-slate-100 px-3 py-2 text-xs font-medium text-red-600 hover:bg-red-50 dark:border-slate-800 dark:text-red-400 dark:hover:bg-red-950/40"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>Log Out</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div
            className={`relative z-10 ${actions && !hideActionsOnMobile ? 'flex' : 'hidden sm:flex'} w-full flex-wrap items-center gap-2 sm:w-auto sm:shrink-0 sm:justify-end`}
          >
            {inlineHeaderControl && <div className="hidden sm:block">{inlineHeaderControl}</div>}
            {actions}
            <div className="hidden sm:block">
              <LanguageSwitcher compact />
            </div>
            {onNotificationBellClick && (
              <button
                type="button"
                onClick={onNotificationBellClick}
                aria-label={
                  notificationBellAriaLabel ||
                  (notificationUnreadCount > 0
                    ? `Notifications (${notificationUnreadCount} unread)`
                    : 'Notifications')
                }
                className="relative hidden min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:inline-flex dark:border-white/20 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Bell className="h-4 w-4" aria-hidden="true" />
                {notificationUnreadCount > 0 && (
                  <span
                    aria-hidden="true"
                    data-testid="desktop-bell-badge"
                    className="absolute right-1 top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 font-mono text-[9px] font-bold leading-none text-white shadow-xs"
                  >
                    {notificationUnreadCount > 9 ? '9+' : notificationUnreadCount}
                  </span>
                )}
              </button>
            )}

            {/* Desktop compact Account Menu */}
            <div className="relative hidden sm:block" ref={desktopAccountMenuRef}>
              <button
                type="button"
                onClick={() => setAccountMenuOpen((o) => !o)}
                aria-label="Open account menu"
                aria-expanded={accountMenuOpen}
                aria-haspopup="menu"
                className="flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-slate-700/80 dark:bg-[#0B1220] dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-emerald-500/15 text-[11px] font-bold text-[#065F46] dark:bg-emerald-500/20 dark:text-emerald-400">
                  <AuthorizedImage
                    src={user?.photoUrl}
                    alt={user?.name || 'User'}
                    className="h-full w-full object-cover"
                    fallback={<span>{initials}</span>}
                  />
                </span>
                <span className="max-w-[110px] truncate">{user?.name || 'Account'}</span>
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              </button>

              {accountMenuOpen && (
                <div
                  role="menu"
                  className="pg-modal-panel absolute right-0 top-full z-50 mt-2 w-64 max-w-[calc(100vw-1.5rem)] rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-800 dark:bg-[#0B1220]"
                >
                  <div className="border-b border-slate-100 px-3 py-2 dark:border-slate-800">
                    <p className="truncate text-xs font-semibold text-slate-900 dark:text-white">{user?.name}</p>
                    <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">{user?.email}</p>
                  </div>
                  <Link
                    to="/dashboard/settings?tab=account"
                    onClick={() => setAccountMenuOpen(false)}
                    className="mt-1 flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    <span>Account Settings</span>
                  </Link>
                  <Link
                    to="/dashboard/settings?tab=security"
                    onClick={() => setAccountMenuOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Security</span>
                  </Link>
                  {user?.role === 'OWNER' && (
                    <>
                      <Link
                        to="/dashboard/settings?tab=hostel"
                        onClick={() => setAccountMenuOpen(false)}
                        className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <Building2 className="h-3.5 w-3.5" />
                        <span>Hostel Settings</span>
                      </Link>
                      <Link
                        to="/dashboard/subscription-billing"
                        onClick={() => setAccountMenuOpen(false)}
                        className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <CreditCard className="h-3.5 w-3.5" />
                        <span>Subscription Billing</span>
                      </Link>
                    </>
                  )}
                  <Link
                    to="/dashboard/about"
                    onClick={() => setAccountMenuOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <Info className="h-3.5 w-3.5" />
                    <span>About PGMantra</span>
                  </Link>
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="mt-1 flex w-full items-center gap-2 rounded-lg border-t border-slate-100 px-3 py-2 text-xs font-medium text-red-600 hover:bg-red-50 dark:border-slate-800 dark:text-red-400 dark:hover:bg-red-950/40"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Log Out</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="min-w-0 flex-1 p-4 pb-28 sm:p-6 sm:pb-28 lg:p-8 lg:pb-8">
          {organization?.accountTier === 'LISTING_ONLY' && user?.role === 'OWNER' && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-emerald-500/30 bg-emerald-500/8 px-3.5 py-2.5 text-xs sm:px-4 sm:py-3 sm:text-sm dark:border-emerald-400/25 dark:bg-[#0B1220]">
              <div className="min-w-0">
                <p className="font-display font-bold text-slate-900 dark:text-white">
                  Listing-Only Mode Active
                </p>
                <p className="hidden text-xs text-slate-600 sm:block dark:text-slate-300">
                  Upgrade to Listing + Software to unlock Bed Map, automated WhatsApp Rent Alerts &amp; Digital Receipts (30-Day Free Trial).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to="/dashboard/properties?editPublic=1"
                  className="pg-btn-secondary min-h-[44px] shrink-0 px-3.5 py-1.5 text-xs"
                >
                  Edit Listing
                </Link>
                <Link
                  to="/dashboard/subscription-billing"
                  className="pg-btn-primary min-h-[44px] shrink-0 px-4 py-1.5 text-xs"
                >
                  Unlock Software
                </Link>
              </div>
            </div>
          )}
          <div key={location.pathname} className="pg-page-enter">
            {children}
          </div>
        </main>
      </div>

      {/* Mobile & Tablet More Sheet (portaled to body so fixed layering covers headers cleanly) */}
      {moreOpen &&
        (() => {
          const sheetNode = (
            <div
              ref={moreDialogRef}
              tabIndex={-1}
              className="pointer-events-auto fixed inset-0 z-[70] flex items-end justify-center md:hidden"
              role="dialog"
              aria-modal="true"
              aria-label="More hostel options"
            >
              <div
                className="fixed inset-0 z-0 bg-slate-950/55"
                onClick={() => setMoreOpen(false)}
                aria-hidden="true"
              />
              <div className="pg-modal-panel pointer-events-auto relative z-10 w-full max-w-lg rounded-t-3xl border-t border-slate-200 bg-white pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl dark:border-white/15 dark:bg-[#0B1220]">
                <div className="flex justify-center pt-2.5">
                  <span className="h-1 w-10 rounded-full bg-slate-300 dark:bg-white/20" aria-hidden="true" />
                </div>
                <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-white/10">
                  <div>
                    <p className="font-display text-base font-bold text-slate-900 dark:text-white">
                      {organization?.name || 'Hostel Register'}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {user?.name} · {user?.role === 'OWNER' ? 'Owner' : 'Manager'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMoreOpen(false)}
                    aria-label="Close more options"
                    className="flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                <div className="max-h-[68dvh] overflow-y-auto overscroll-contain px-4 py-3">
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {getVisibleMoreMenuItems(user?.role).map((item) => {
                      const Icon = item.icon;
                      const active = isNavItemActive(item.id);
                      return (
                        <Link
                          key={item.id}
                          to={item.to}
                          onClick={() => setMoreOpen(false)}
                          className={`flex min-h-[52px] items-center gap-3 rounded-xl border px-3.5 py-2.5 transition-colors active:scale-[0.99] ${
                            active
                              ? 'border-[#065F46] bg-emerald-500/10 text-[#065F46] dark:border-emerald-400/50 dark:bg-emerald-500/20 dark:text-emerald-400'
                              : 'border-slate-200 bg-slate-50/70 text-slate-800 hover:bg-slate-100 dark:border-slate-800 dark:bg-[#050A14] dark:text-slate-200 dark:hover:bg-slate-800'
                          }`}
                        >
                          <Icon className="h-5 w-5 shrink-0 text-[#065F46] dark:text-emerald-400" />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold leading-tight">{item.label}</p>
                            <p className="truncate text-xs text-slate-500 dark:text-slate-400">{item.sub}</p>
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
                        {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                        <span>{darkMode ? 'Light Appearance' : 'Dark Appearance'}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="flex min-h-[48px] w-full items-center gap-2.5 rounded-xl border border-red-200 bg-red-50/60 px-3.5 py-2.5 text-sm font-semibold text-red-700 hover:bg-red-100 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-400"
                    >
                      <LogOut className="h-4 w-4" />
                      <span>Log Out</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
          return typeof document !== 'undefined' && document.body
            ? createPortal(sheetNode, document.body)
            : sheetNode;
        })()}

      {/* Floating Pill Dock with Shared Sliding Active Indicator */}
      <nav
        aria-label="Owner bottom navigation"
        className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-30 mx-auto max-w-md rounded-2xl border border-slate-200/90 bg-white/95 p-1.5 shadow-[0_12px_32px_rgba(5,11,36,0.16)] backdrop-blur-xl md:hidden dark:border-white/15 dark:bg-[#0B1220]/95"
      >
        {(() => {
          const activeDockIndex = moreOpen ? 3 : isBottomHome ? 0 : isBottomStudents ? 1 : isBottomRent ? 2 : 3;
          const homeActive = isBottomHome && !moreOpen;
          const studentsActive = isBottomStudents && !moreOpen;
          const rentActive = isBottomRent && !moreOpen;
          const moreActive = moreOpen || isBottomMore;
          return (
            <div className="relative grid grid-cols-4 items-center">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-0 w-1/4 p-0.5 transition-transform duration-300 ease-out"
                style={{ transform: `translateX(${activeDockIndex * 100}%)` }}
              >
                <span className="block h-full w-full rounded-xl border border-emerald-500/30 bg-emerald-500/10 shadow-2xs dark:border-emerald-400/35 dark:bg-emerald-500/20" />
              </span>

              <Link
                to="/dashboard"
                aria-current={homeActive ? 'page' : undefined}
                className={`relative z-10 flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                  homeActive
                    ? 'text-[#065F46] dark:text-emerald-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <span className="relative inline-flex">
                  <Home className="h-5 w-5" aria-hidden="true" />
                </span>
                <span className="whitespace-nowrap leading-none">Home</span>
              </Link>

              <Link
                to="/dashboard/tenants"
                aria-current={studentsActive ? 'page' : undefined}
                className={`relative z-10 flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                  studentsActive
                    ? 'text-[#065F46] dark:text-emerald-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <span className="relative inline-flex">
                  <Users className="h-5 w-5" aria-hidden="true" />
                  {studentsBadgeCount > 0 && (
                    <span
                      aria-label={`${studentsBadgeCount} student alerts`}
                      data-testid="dock-badge-students"
                      className="absolute -top-1 -right-2 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[#065F46] px-1 font-mono text-[9px] font-bold leading-none text-white"
                    >
                      {studentsBadgeCount > 9 ? '9+' : studentsBadgeCount}
                    </span>
                  )}
                </span>
                <span className="whitespace-nowrap leading-none">Students</span>
              </Link>

              <Link
                to="/dashboard/billing"
                aria-current={rentActive ? 'page' : undefined}
                className={`relative z-10 flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                  rentActive
                    ? 'text-[#065F46] dark:text-emerald-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <span className="relative inline-flex">
                  <CreditCard className="h-5 w-5" aria-hidden="true" />
                  {rentBadgeCount > 0 && (
                    <span
                      aria-label={`${rentBadgeCount} rent alerts`}
                      data-testid="dock-badge-rent"
                      className="absolute -top-1 -right-2 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-rose-500 px-1 font-mono text-[9px] font-bold leading-none text-white"
                    >
                      {rentBadgeCount > 9 ? '9+' : rentBadgeCount}
                    </span>
                  )}
                </span>
                <span className="whitespace-nowrap leading-none">Rent</span>
              </Link>

              <button
                type="button"
                onClick={() => setMoreOpen((prev) => !prev)}
                aria-expanded={moreOpen}
                className={`relative z-10 flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                  moreActive
                    ? 'text-[#065F46] dark:text-emerald-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <span className="relative inline-flex">
                  <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
                  {moreBadgeCount > 0 && (
                    <span
                      aria-label={`${moreBadgeCount} items need review`}
                      data-testid="dock-badge-more"
                      className="absolute -top-1 -right-2 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-amber-500 px-1 font-mono text-[9px] font-bold leading-none text-slate-950"
                    >
                      {moreBadgeCount > 9 ? '9+' : moreBadgeCount}
                    </span>
                  )}
                </span>
                <span className="whitespace-nowrap leading-none">More</span>
              </button>
            </div>
          );
        })()}
      </nav>
    </div>
  );
}
