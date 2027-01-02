import React, { lazy, Suspense, useLayoutEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { LanguageProvider } from './context/LanguageContext';
import { ToastProvider } from './context/ToastContext';
import { RouteErrorBoundary } from './components/ui/RouteErrorBoundary';
import { FestivalAmbientLayer } from './components/common/FestivalAmbientLayer';
import { getDashboardRouteForRole } from './lib/authRoles';
import { LandingPage } from './pages/LandingPage';
import { HostelDirectoryPage } from './pages/HostelDirectoryPage';

const AboutPage = lazy(() => import('./pages/InfoPages').then((m) => ({ default: m.AboutPage })));
const SecurityPage = lazy(() => import('./pages/SecurityPage').then((m) => ({ default: m.SecurityPage })));
const WhatsappInfoPage = lazy(() => import('./pages/WhatsappInfoPage').then((m) => ({ default: m.WhatsappInfoPage })));
const HelpPage = lazy(() => import('./pages/HelpPage').then((m) => ({ default: m.HelpPage })));
const PricingPage = lazy(() => import('./pages/PricingPage').then((m) => ({ default: m.PricingPage })));
const PilotPage = lazy(() => import('./pages/PilotPage').then((m) => ({ default: m.PilotPage })));
const PartnersPage = lazy(() => import('./pages/PartnersPage').then((m) => ({ default: m.PartnersPage })));
const TeluguLandingPage = lazy(() =>
  import('./pages/TeluguLandingPage').then((m) => ({ default: m.TeluguLandingPage }))
);
const ToolsHubPage = lazy(() =>
  import('./pages/tools/ToolsHubPage').then((m) => ({ default: m.ToolsHubPage }))
);
const ElectricityBillSplitterPage = lazy(() =>
  import('./pages/tools/ElectricityBillSplitterPage').then((m) => ({
    default: m.ElectricityBillSplitterPage,
  }))
);
const WhatsappRentReminderToolPage = lazy(() =>
  import('./pages/tools/WhatsappRentReminderToolPage').then((m) => ({
    default: m.WhatsappRentReminderToolPage,
  }))
);
const RoommateExpenseSplitterPage = lazy(() =>
  import('./pages/tools/RoommateExpenseSplitterPage').then((m) => ({
    default: m.RoommateExpenseSplitterPage,
  }))
);
const BlogIndexPage = lazy(() =>
  import('./pages/BlogPages').then((m) => ({ default: m.BlogIndexPage }))
);
const RegisterVsSoftwareGuidePage = lazy(() =>
  import('./pages/BlogPages').then((m) => ({ default: m.RegisterVsSoftwareGuidePage }))
);
const CollectRentWhatsappUpiGuidePage = lazy(() =>
  import('./pages/BlogPages').then((m) => ({ default: m.CollectRentWhatsappUpiGuidePage }))
);
const CityOwnerLandingPage = lazy(() =>
  import('./pages/CityOwnerLandingPage').then((m) => ({ default: m.CityOwnerLandingPage }))
);
const AboutDashboardPage = lazy(() =>
  import('./pages/dashboard/AboutDashboardPage').then((m) => ({ default: m.AboutDashboardPage }))
);
const ContactPage = lazy(() => import('./pages/InfoPages').then((m) => ({ default: m.ContactPage })));
const PrivacyPolicyPage = lazy(() => import('./pages/InfoPages').then((m) => ({ default: m.PrivacyPolicyPage })));
const TermsPage = lazy(() => import('./pages/InfoPages').then((m) => ({ default: m.TermsPage })));
const PublicListingPage = lazy(() =>
  import('./pages/PublicListingPage').then((m) => ({ default: m.PublicListingPage }))
);
const PublicJoinPage = lazy(() =>
  import('./pages/PublicJoinPage').then((m) => ({ default: m.PublicJoinPage }))
);
const PublicReceiptConfirmPage = lazy(() =>
  import('./pages/PublicReceiptConfirmPage').then((m) => ({ default: m.PublicReceiptConfirmPage }))
);
const LoginPage = lazy(() => import('./pages/LoginPage').then((m) => ({ default: m.LoginPage })));
const AcceptInvitationPage = lazy(() =>
  import('./pages/AcceptInvitationPage').then((m) => ({ default: m.AcceptInvitationPage }))
);
const PlatformAdminPage = lazy(() =>
  import('./pages/PlatformAdminPage').then((m) => ({ default: m.PlatformAdminPage }))
);
const NotificationBillingPage = lazy(() =>
  import('./pages/dashboard/NotificationBillingPage').then((m) => ({
    default: m.NotificationBillingPage,
  }))
);
const NotificationInboxPage = lazy(() =>
  import('./pages/dashboard/NotificationInboxPage').then((m) => ({
    default: m.NotificationInboxPage,
  }))
);
const BillingPage = lazy(() =>
  import('./pages/dashboard/BillingPage').then((m) => ({ default: m.BillingPage }))
);
const SubscriptionBillingPage = lazy(() =>
  import('./pages/dashboard/SubscriptionBillingPage').then((m) => ({
    default: m.SubscriptionBillingPage,
  }))
);
const ComplaintsPage = lazy(() =>
  import('./pages/dashboard/ComplaintsPage').then((m) => ({ default: m.ComplaintsPage }))
);
const ExpensesPage = lazy(() =>
  import('./pages/dashboard/ExpensesPage').then((m) => ({ default: m.ExpensesPage }))
);
const LeadsPage = lazy(() =>
  import('./pages/dashboard/LeadsPage').then((m) => ({ default: m.LeadsPage }))
);
const LogbookActivityPage = lazy(() =>
  import('./pages/dashboard/LogbookActivityPage').then((m) => ({ default: m.LogbookActivityPage }))
);
const NoticesPage = lazy(() =>
  import('./pages/dashboard/NoticesPage').then((m) => ({ default: m.NoticesPage }))
);
const OverviewPage = lazy(() =>
  import('./pages/dashboard/OverviewPage').then((m) => ({ default: m.OverviewPage }))
);
const PropertiesPage = lazy(() =>
  import('./pages/dashboard/PropertiesPage').then((m) => ({ default: m.PropertiesPage }))
);
const SettingsPage = lazy(() =>
  import('./pages/dashboard/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);
const TenantDetailPage = lazy(() =>
  import('./pages/dashboard/TenantDetailPage').then((m) => ({ default: m.TenantDetailPage }))
);
const TenantsPage = lazy(() =>
  import('./pages/dashboard/TenantsPage').then((m) => ({ default: m.TenantsPage }))
);
const TenantPortalPage = lazy(() =>
  import('./pages/tenant/TenantPortalPage').then((m) => ({ default: m.TenantPortalPage }))
);

function RouteLoadingFallback() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading page"
      className="pg-canvas-grid min-h-dvh text-slate-900 dark:text-slate-100"
    >
      <div className="border-b border-slate-200/80 bg-white/90 px-4 py-3.5 dark:border-white/10 dark:bg-[#030712]/90">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4">
          <div className="h-7 w-32 animate-pulse rounded-lg bg-slate-200/80 dark:bg-slate-800" />
          <div className="h-9 w-24 animate-pulse rounded-full bg-slate-200/70 dark:bg-slate-800" />
        </div>
      </div>
      <div className="mx-auto max-w-7xl space-y-5 px-4 py-8 sm:px-6 lg:px-8">
        <div className="h-8 w-64 animate-pulse rounded-xl bg-slate-200/80 dark:bg-slate-800" />
        <div className="h-11 w-full animate-pulse rounded-xl bg-slate-200/70 dark:bg-slate-800/80" />
        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-72 animate-pulse rounded-2xl border border-slate-200/70 bg-white/80 dark:border-slate-800 dark:bg-slate-900/70"
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function RoutedErrorBoundaryShell({ children }: { children: React.ReactNode }) {
  const { pathname, search } = useLocation();
  return <RouteErrorBoundary resetKey={`${pathname}${search}`}>{children}</RouteErrorBoundary>;
}

function RouteScrollManager() {
  const { pathname, hash } = useLocation();

  useLayoutEffect(() => {
    const target = hash ? document.getElementById(hash.slice(1)) : null;
    if (target) {
      target.scrollIntoView({ block: 'start' });
      return;
    }

    const root = document.documentElement;
    const previousScrollBehavior = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    const restoreTimer = window.setTimeout(() => {
      root.style.scrollBehavior = previousScrollBehavior;
    }, 150);

    return () => {
      window.clearTimeout(restoreTimer);
      root.style.scrollBehavior = previousScrollBehavior;
    };
  }, [pathname, hash]);

  return null;
}

function RequireRoleRoute({
  allowed,
  children,
}: {
  allowed: Array<'OWNER' | 'MANAGER' | 'TENANT' | 'ADMIN'>;
  children: React.ReactNode;
}) {
  const { user, loading } = useAuth();

  if (loading) {
    return <RouteLoadingFallback />;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (!allowed.some((role) => role === user.role)) {
    return <Navigate to={getDashboardRouteForRole(user.role)} replace />;
  }

  return <>{children}</>;
}

export default function App() {
  return (
    <BrowserRouter>
      <RouteScrollManager />
      <ToastProvider>
        <LanguageProvider>
          <AuthProvider>
            <FestivalAmbientLayer />
            <RoutedErrorBoundaryShell>
              <Suspense fallback={<RouteLoadingFallback />}>
                <Routes>
                  <Route path="/" element={<LandingPage />} />
                  <Route
                    path="/hostels"
                    element={
                      <RouteErrorBoundary title="Unable to load Hostels Directory">
                        <HostelDirectoryPage />
                      </RouteErrorBoundary>
                    }
                  />
                  <Route
                    path="/hostels/:locationSlug"
                    element={
                      <RouteErrorBoundary title="Unable to load Hostels Directory">
                        <HostelDirectoryPage />
                      </RouteErrorBoundary>
                    }
                  />
                  <Route
                    path="/pg"
                    element={
                      <RouteErrorBoundary title="Unable to load Hostels Directory">
                        <HostelDirectoryPage />
                      </RouteErrorBoundary>
                    }
                  />
                <Route path="/about" element={<AboutPage />} />
                <Route path="/security" element={<SecurityPage />} />
                <Route path="/whatsapp" element={<WhatsappInfoPage />} />
                <Route path="/help" element={<HelpPage />} />
                <Route path="/pricing" element={<PricingPage />} />
                <Route path="/pilot" element={<PilotPage />} />
                <Route path="/partners" element={<PartnersPage />} />
                <Route path="/tools" element={<ToolsHubPage />} />
                <Route path="/tools/electricity-bill-splitter" element={<ElectricityBillSplitterPage />} />
                <Route
                  path="/tools/whatsapp-rent-reminder-generator"
                  element={<WhatsappRentReminderToolPage uiLang="en" />}
                />
                <Route path="/tools/roommate-expense-splitter" element={<RoommateExpenseSplitterPage />} />
                <Route path="/blog" element={<BlogIndexPage />} />
                <Route
                  path="/blog/hostel-register-vs-pg-management-software"
                  element={<RegisterVsSoftwareGuidePage />}
                />
                <Route
                  path="/blog/how-to-collect-pg-rent-on-time-whatsapp-upi"
                  element={<CollectRentWhatsappUpiGuidePage />}
                />
                <Route
                  path="/hostel-management-software-vijayawada"
                  element={<CityOwnerLandingPage cityKey="vijayawada" />}
                />
                <Route
                  path="/hostel-management-software-guntur"
                  element={<CityOwnerLandingPage cityKey="guntur" />}
                />
                <Route path="/te" element={<TeluguLandingPage />} />
                <Route
                  path="/te/tools/whatsapp-rent-reminder-generator"
                  element={<WhatsappRentReminderToolPage uiLang="te" />}
                />
                <Route path="/contact" element={<ContactPage />} />
                <Route path="/privacy" element={<PrivacyPolicyPage />} />
                <Route path="/terms" element={<TermsPage />} />
                <Route path="/login" element={<LoginPage />} />
                <Route path="/receipt-confirm" element={<PublicReceiptConfirmPage />} />
                <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
                <Route
                  path="/platform-admin"
                  element={
                    <RequireRoleRoute allowed={['ADMIN']}>
                      <PlatformAdminPage />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/platform-admin/business"
                  element={
                    <RequireRoleRoute allowed={['ADMIN']}>
                      <PlatformAdminPage initialSection="overview" />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/platform-admin/audit"
                  element={
                    <RequireRoleRoute allowed={['ADMIN']}>
                      <PlatformAdminPage initialSection="audit" />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/platform-admin/leads"
                  element={
                    <RequireRoleRoute allowed={['ADMIN']}>
                      <PlatformAdminPage initialSection="leads" />
                    </RequireRoleRoute>
                  }
                />
                <Route path="/platform-admin/invitations" element={<RequireRoleRoute allowed={['ADMIN']}><PlatformAdminPage initialSection="invitations" /></RequireRoleRoute>} />
          <Route path="/platform-admin/directory-hostels" element={<RequireRoleRoute allowed={['ADMIN']}><PlatformAdminPage initialSection="directoryHostels" /></RequireRoleRoute>} />
                <Route path="/platform-admin/coupons" element={<RequireRoleRoute allowed={['ADMIN']}><PlatformAdminPage initialSection="coupons" /></RequireRoleRoute>} />
                <Route path="/platform-admin/notification-pricing" element={<RequireRoleRoute allowed={['ADMIN']}><PlatformAdminPage initialSection="notificationPricing" /></RequireRoleRoute>} />
                <Route path="/platform-admin/integrations" element={<RequireRoleRoute allowed={['ADMIN']}><PlatformAdminPage initialSection="integrations" /></RequireRoleRoute>} />
                <Route path="/platform-admin/about" element={<RequireRoleRoute allowed={['ADMIN']}><PlatformAdminPage initialSection="about" /></RequireRoleRoute>} />
                <Route
                  path="/platform-admin/pricing"
                  element={
                    <RequireRoleRoute allowed={['ADMIN']}>
                      <PlatformAdminPage initialSection="pricing" />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/platform-admin/pricing/:versionId"
                  element={
                    <RequireRoleRoute allowed={['ADMIN']}>
                      <PlatformAdminPage initialSection="pricing" />
                    </RequireRoleRoute>
                  }
                />
                <Route path="/pg/:slug" element={<PublicListingPage />} />
                <Route path="/join/:slug" element={<PublicJoinPage />} />

                <Route
                  path="/dashboard"
                  element={
                    <RequireRoleRoute allowed={['OWNER', 'MANAGER']}>
                      <OverviewPage />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/dashboard/properties"
                  element={
                    <RequireRoleRoute allowed={['OWNER', 'MANAGER']}>
                      <PropertiesPage />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/dashboard/properties/:id/logbook"
                  element={<Navigate to="/dashboard/tenants?new=1" replace />}
                />
                <Route
                  path="/dashboard/tenants"
                  element={
                    <RequireRoleRoute allowed={['OWNER', 'MANAGER']}>
                      <TenantsPage />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/dashboard/tenants/:id"
                  element={
                    <RequireRoleRoute allowed={['OWNER', 'MANAGER']}>
                      <TenantDetailPage />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/dashboard/billing"
                  element={
                    <RequireRoleRoute allowed={['OWNER', 'MANAGER']}>
                      <BillingPage />
                    </RequireRoleRoute>
                  }
                />
                <Route path="/dashboard/subscription-billing" element={<RequireRoleRoute allowed={['OWNER']}><SubscriptionBillingPage /></RequireRoleRoute>} />
                <Route path="/dashboard/notification-billing" element={<RequireRoleRoute allowed={['OWNER']}><NotificationBillingPage /></RequireRoleRoute>} />
                <Route path="/dashboard/inbox" element={<RequireRoleRoute allowed={['OWNER','MANAGER']}><NotificationInboxPage /></RequireRoleRoute>} />
                <Route
                  path="/dashboard/complaints"
                  element={
                    <RequireRoleRoute allowed={['OWNER', 'MANAGER']}>
                      <ComplaintsPage />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/dashboard/notices"
                  element={
                    <RequireRoleRoute allowed={['OWNER', 'MANAGER']}>
                      <NoticesPage />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/dashboard/leads"
                  element={
                    <RequireRoleRoute allowed={['OWNER', 'MANAGER']}>
                      <LeadsPage />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/dashboard/expenses"
                  element={
                    <RequireRoleRoute allowed={['OWNER', 'MANAGER']}>
                      <ExpensesPage />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/dashboard/logbook"
                  element={
                    <RequireRoleRoute allowed={['OWNER', 'MANAGER']}>
                      <LogbookActivityPage />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/dashboard/settings"
                  element={
                    <RequireRoleRoute allowed={['OWNER', 'MANAGER']}>
                      <SettingsPage />
                    </RequireRoleRoute>
                  }
                />
                <Route
                  path="/dashboard/about"
                  element={
                    <RequireRoleRoute allowed={['OWNER', 'MANAGER']}>
                      <AboutDashboardPage />
                    </RequireRoleRoute>
                  }
                />

                <Route
                  path="/tenant"
                  element={
                    <RequireRoleRoute allowed={['TENANT']}>
                      <TenantPortalPage />
                    </RequireRoleRoute>
                  }
                />

                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Suspense>
            </RoutedErrorBoundaryShell>
          </AuthProvider>
        </LanguageProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
