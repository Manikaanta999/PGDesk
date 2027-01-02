import { Select } from '../../components/ui/Select';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import {
  Building2,
  Copy,
  HelpCircle,
  KeyRound,
  Landmark,
  Plus,
  QrCode,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { AccountSettingsPanel } from '../../components/account/AccountSettingsPanel';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { WhatsAppIntegrationCard } from '../../components/settings/WhatsAppIntegrationCard';
import { isFestivalThemesEnabled, setFestivalThemesEnabled } from '../../lib/festivals';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { AuthorizedImage } from '../../components/ui/AuthorizedImage';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import { FileUploadField } from '../../components/ui/FileUploadField';
import { LanguageSwitcher } from '../../components/ui/LanguageSwitcher';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import { formatDateIN, formatDateTimeIST, formatLocalDateTime } from '../../lib/format';
import { PASSWORD_MIN_LENGTH, validateNewPassword } from '../../lib/passwordPolicy';
import { isPilotOrganization } from '../../lib/subscriptionPolicy';
import {
  MAX_ORGANIZATION_PAYMENT_METHODS,
  normalizePaymentMethodsList,
  type OrganizationPaymentMethod,
  type PaymentMethodKind,
  resolveOrganizationPaymentMethods,
  syncLegacyOrgPaymentFields,
} from '../../lib/upiPayment';

export function SettingsPage() {
  const { user, organization, refreshSession } = useAuth();
  const { tHeading, language } = useLanguage();
  const isTe = language === 'te';
  const [seasonalAccentsEnabled, setSeasonalAccentsEnabled] = useState(() => isFestivalThemesEnabled());
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const isOwner = user?.role === 'OWNER';
  const tabParam = searchParams.get('tab');
  const activeTab: 'hostel' | 'account' | 'security' | 'help' =
    tabParam === 'account'
      ? 'account'
      : tabParam === 'security'
        ? 'security'
        : tabParam === 'help'
          ? 'help'
          : isOwner
            ? 'hostel'
            : 'account';

  const setActiveTab = (tab: 'hostel' | 'account' | 'security' | 'help') => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  const [orgForm, setOrgForm] = useState({
    name: '',
    brandColor: '#0F766E',
    upiId: '',
    upiPayeeName: '',
    gstin: '',
    gstRatePct: 0,
    billingDayDefault: 1,
    dueDaysAfterInvoice: 5,
    lateFeePerDay: 0,
    graceDays: 3,
    noticePeriodDays: 30,
    phone: '',
    email: '',
    address: '',
    bankDetails: '',
    paymentMethods: [] as OrganizationPaymentMethod[],
    paymentInstructions: '',
    defaultTenantInviteChannel: 'WHATSAPP' as 'WHATSAPP' | 'EMAIL' | 'BOTH',
  });
  const [quota, setQuota] = useState<{
    propertiesCount: number;
    bedsCount: number;
    limits: { label: string; maxProperties: number | null; maxBeds: number | null };
  } | null>(null);
  const [subscription, setSubscription] = useState<{
    status: string;
    accessAllowed: boolean;
    trialEndsAt: string | null;
  } | null>(null);
  const isOwnerPilotTester =
    isOwner &&
    (isPilotOrganization(organization) ||
      (subscription?.status === 'PILOT' && subscription.accessAllowed));
  const [staff, setStaff] = useState<Array<{ id: number; name: string; email: string; phone: string | null; role: string }>>([]);
  const [pendingInvitations, setPendingInvitations] = useState<Array<{ id: number; name: string; email: string; expiresAt: string }>>([]);
  const [initialPayoutSnapshot, setInitialPayoutSnapshot] = useState({
    upiId: '',
    upiPayeeName: '',
    gstin: '',
    bankDetails: '',
    paymentMethodsJson: '[]',
  });
  const [settingsCurrentPassword, setSettingsCurrentPassword] = useState('');
  const [adminUsers, setAdminUsers] = useState<
    Array<{ id: number; name: string; email: string; phone: string | null; role: 'MANAGER' | 'TENANT'; hasPassword: boolean }>
  >([]);
  const [managerProperties, setManagerProperties] = useState<Array<{ id: number; name: string }>>([]);
  const [adminUserSearch, setAdminUserSearch] = useState('');
  const [resetTarget, setResetTarget] = useState<{
    id: number;
    name: string;
    email: string;
    role: string;
  } | null>(null);
  const [adminNewPassword, setAdminNewPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');
  const [adminResetBusy, setAdminResetBusy] = useState(false);

  const [auditLogs, setAuditLogs] = useState<
    Array<{
      id: number;
      actorName: string;
      actorRole: string;
      action: string;
      module?: string;
      entityType: string;
      description?: string;
      createdAt: string;
    }>
  >([]);
  const [saving, setSaving] = useState(false);

  const [showInvite, setShowInvite] = useState(false);
  const [inviteForm, setInviteForm] = useState({
    name: '',
    email: '',
    phone: '',
    assignedPropertyIds: [] as number[],
  });
  const [invitationUrl, setInvitationUrl] = useState<string | null>(null);
  const [invitingStaff, setInvitingStaff] = useState(false);
  const [inviteActionId, setInviteActionId] = useState<number | null>(null);
  const inviteLockRef = useRef(false);
  const inviteActionLockRef = useRef(false);

  const [loadError, setLoadError] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    if (!isOwner) {
      setLoadError(null);
      return;
    }
    setLoadError(null);
    try {
      const res = await apiFetch<any>('/api/settings');
      if (res.organization) {
        const resolvedMethods = resolveOrganizationPaymentMethods(res.organization);
        setOrgForm({
          name: res.organization.name || '',
          brandColor: res.organization.brandColor || '#0F766E',
          upiId: res.organization.upiId || '',
          upiPayeeName: res.organization.upiPayeeName || '',
          gstin: res.organization.gstin || '',
          gstRatePct: res.organization.gstRatePct ?? 0,
          billingDayDefault: res.organization.billingDayDefault ?? 1,
          dueDaysAfterInvoice: res.organization.dueDaysAfterInvoice ?? 5,
          lateFeePerDay: res.organization.lateFeePerDay ?? 0,
          graceDays: res.organization.graceDays ?? 3,
          noticePeriodDays: res.organization.noticePeriodDays ?? 30,
          phone: res.organization.phone || '',
          email: res.organization.email || '',
          address: res.organization.address || '',
          bankDetails: res.organization.bankDetails || '',
          paymentMethods: resolvedMethods,
          paymentInstructions: res.organization.paymentInstructions || '',
          defaultTenantInviteChannel:
            res.organization.defaultTenantInviteChannel === 'EMAIL' ||
            res.organization.defaultTenantInviteChannel === 'BOTH'
              ? res.organization.defaultTenantInviteChannel
              : 'WHATSAPP',
        });
      }
      if (res.quota) {
        setQuota(res.quota);
      }
      setSubscription(res.subscription || null);
      setStaff(res.staff || []);
      setPendingInvitations(res.pendingInvitations || []);
      if (res.organization) {
        const resolvedMethods = resolveOrganizationPaymentMethods(res.organization);
        setInitialPayoutSnapshot({
          upiId: res.organization.upiId || '',
          upiPayeeName: res.organization.upiPayeeName || '',
          gstin: res.organization.gstin || '',
          bankDetails: res.organization.bankDetails || '',
          paymentMethodsJson: JSON.stringify(resolvedMethods),
        });
        setSettingsCurrentPassword('');
      }
      setManagerProperties(res.properties || []);
      setAuditLogs(res.auditLogs || []);
      if (isOwner) {
        const adminRes = await apiFetch<{
          users: Array<{
            id: number;
            name: string;
            email: string;
            phone: string | null;
            role: 'MANAGER' | 'TENANT';
            hasPassword: boolean;
          }>;
        }>('/api/admin/users');
        setAdminUsers(adminRes.users || []);
      }
    } catch (err: any) {
      const msg = err.message || 'Failed to load settings';
      setLoadError(msg);
      showToast(msg, 'error');
    }
  }, [isOwner, showToast]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const payoutDetailsChanged =
    orgForm.upiId !== initialPayoutSnapshot.upiId ||
    orgForm.upiPayeeName !== initialPayoutSnapshot.upiPayeeName ||
    orgForm.gstin !== initialPayoutSnapshot.gstin ||
    orgForm.bankDetails !== initialPayoutSnapshot.bankDetails ||
    JSON.stringify(normalizePaymentMethodsList(orgForm.paymentMethods)) !== initialPayoutSnapshot.paymentMethodsJson;

  const updatePaymentMethods = (nextMethods: OrganizationPaymentMethod[]) => {
    const normalized = normalizePaymentMethodsList(nextMethods);
    const synced =
      normalized.length > 0
        ? syncLegacyOrgPaymentFields(normalized, {
            upiId: orgForm.upiId,
            upiPayeeName: orgForm.upiPayeeName,
            bankDetails: orgForm.bankDetails,
          })
        : {
            upiId: orgForm.upiId,
            upiPayeeName: orgForm.upiPayeeName,
            bankDetails: orgForm.bankDetails,
          };
    setOrgForm((prev) => ({
      ...prev,
      paymentMethods: normalized,
      upiId: synced.upiId,
      upiPayeeName: synced.upiPayeeName,
      bankDetails: synced.bankDetails,
    }));
  };

  const addPaymentAccount = (kind: PaymentMethodKind) => {
    if (orgForm.paymentMethods.length >= MAX_ORGANIZATION_PAYMENT_METHODS) {
      showToast(`You can save up to ${MAX_ORGANIZATION_PAYMENT_METHODS} payment accounts.`, 'info');
      return;
    }
    const index = orgForm.paymentMethods.length + 1;
    const label =
      kind === 'UPI'
        ? index === 1
          ? 'Primary UPI'
          : `Backup UPI ${index}`
        : kind === 'BANK'
          ? `Bank Account ${orgForm.paymentMethods.filter((m) => m.kind === 'BANK').length + 1}`
          : `Saved QR ${orgForm.paymentMethods.filter((m) => m.kind === 'QR').length + 1}`;
    const id = `pm-${Date.now().toString(36)}-${index}`;
    updatePaymentMethods([
      ...orgForm.paymentMethods,
      {
        id,
        label,
        kind,
        upiId: '',
        payeeName: orgForm.upiPayeeName || orgForm.name || '',
        bankName: '',
        accountNumber: '',
        ifsc: '',
        qrImageUrl: '',
        isDefault: orgForm.paymentMethods.length === 0,
        isActive: true,
      },
    ]);
  };
  const handleRevokeStaffInvite = async (invitationId: number) => {
    if (inviteActionLockRef.current || inviteActionId === invitationId) return;
    inviteActionLockRef.current = true;
    setInviteActionId(invitationId);
    try {
      await apiFetch(`/api/invitations/${invitationId}/revoke`, { method: 'POST', body: JSON.stringify({}) });
      showToast('Manager invitation revoked');
      await loadSettings();
    } catch (err: any) {
      showToast(err.message || 'Could not revoke invitation', 'error');
    } finally {
      inviteActionLockRef.current = false;
      setInviteActionId(null);
    }
  };
  const handleResendStaffInvite = async (invitationId: number) => {
    if (inviteActionLockRef.current || inviteActionId === invitationId) return;
    inviteActionLockRef.current = true;
    setInviteActionId(invitationId);
    try {
      const result = await apiFetch<{ message: string; invitationUrl?: string }>(`/api/invitations/${invitationId}/resend`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      showToast(result.message);
      if (result.invitationUrl) {
        setInvitationUrl(result.invitationUrl);
        setShowInvite(true);
      }
      await loadSettings();
    } catch (err: any) {
      showToast(err.message || 'Could not resend invitation', 'error');
    } finally {
      inviteActionLockRef.current = false;
      setInviteActionId(null);
    }
  };
  const handleSaveOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify(payoutDetailsChanged && settingsCurrentPassword ? { ...orgForm, currentPassword: settingsCurrentPassword } : orgForm),
      });
      showToast('Hostel & payment settings updated');
      setSettingsCurrentPassword('');
      await refreshSession();
      await loadSettings();
    } catch (err: any) {
      showToast(err.message || 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleInviteStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inviteLockRef.current || invitingStaff) return;
    if (managerProperties.length > 0 && inviteForm.assignedPropertyIds.length === 0) {
      showToast('Select at least one hostel property for this manager.', 'error');
      return;
    }
    inviteLockRef.current = true;
    setInvitingStaff(true);
    try {
      const result = await apiFetch<{ message: string; invitationUrl?: string }>('/api/staff', {
        method: 'POST',
        body: JSON.stringify(inviteForm),
      });
      showToast(result.message);
      setInvitationUrl(result.invitationUrl ?? null);
      if (!result.invitationUrl) setShowInvite(false);
      setInviteForm({ name: '', email: '', phone: '', assignedPropertyIds: [] });
      await loadSettings();
    } catch (err: any) {
      showToast(err.message || 'Staff invite failed', 'error');
    } finally {
      inviteLockRef.current = false;
      setInvitingStaff(false);
    }
  };

  const handleAdminResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    const passwordCheck = validateNewPassword(
      adminNewPassword,
      { email: resetTarget.email, name: resetTarget.name },
      'Temporary password'
    );
    if (!passwordCheck.valid) {
      showToast(
        passwordCheck.message || `Temporary password must be at least ${PASSWORD_MIN_LENGTH} characters`,
        'error'
      );
      return;
    }
    if (adminNewPassword !== adminConfirmPassword) {
      showToast('Passwords do not match', 'error');
      return;
    }
    setAdminResetBusy(true);
    try {
      const res = await apiFetch<{ message: string }>(`/api/admin/users/${resetTarget.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword: adminNewPassword }),
      });
      showToast(res.message);
      setResetTarget(null);
      setAdminNewPassword('');
      setAdminConfirmPassword('');
      await loadSettings();
    } catch (err: any) {
      showToast(err.message || 'Failed to reset user password', 'error');
    } finally {
      setAdminResetBusy(false);
    }
  };

  const filteredAdminUsers = adminUsers.filter((u) => {
    const q = adminUserSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      u.name.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      (u.phone || '').includes(q) ||
      u.role.toLowerCase().includes(q)
    );
  });

  const inputClass =
    'mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

  return (
    <DashboardLayout
      title={
        activeTab === 'help'
          ? 'Help & Owner Guide'
          : tHeading(activeTab === 'hostel' ? 'heading.pageSettings' : 'heading.pageAccountSettings')
      }
      breadcrumb={
        activeTab === 'hostel'
          ? 'Home / Settings'
          : activeTab === 'help'
            ? 'Home / Help'
            : 'Home / Settings / Account & Security'
      }
    >
      <div className="min-w-0 space-y-6 overflow-x-clip">
        {loadError && (
          <ErrorRetryCard
            title="Could not load settings"
            message={loadError}
            onRetry={() => void loadSettings()}
          />
        )}
        {/* Top Settings View Tabs */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
          {isOwner && (
            <button
              type="button"
              onClick={() => setActiveTab('hostel')}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                activeTab === 'hostel'
                  ? 'bg-[#065F46] text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <Building2 className="h-3.5 w-3.5" />
              <span>Hostel &amp; Rent Settings</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('account')}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'account' || activeTab === 'security'
                ? 'bg-[#065F46] text-white'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>Account &amp; Security</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('help')}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'help'
                ? 'bg-[#065F46] text-white'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-[#0B1220] dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <HelpCircle className="h-3.5 w-3.5" />
            <span>Help</span>
          </button>
        </div>

        {activeTab === 'hostel' && isOwner && subscription && (
          <section className="pg-card-static p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                {isOwnerPilotTester ? "You're an Early Pilot Tester" : 'Subscription status'}
              </h2>
              <Link
                to="/dashboard/subscription-billing"
                className="text-xs font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
              >
                {isOwnerPilotTester ? 'Subscription Billing (Coming Soon)' : 'Manage Billing'}
              </Link>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="inline-flex rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                {isOwnerPilotTester ? 'Free Pilot Access' : subscription.status.replace(/_/g, ' ')}
              </span>
              {subscription.status === 'TRIALING' && subscription.trialEndsAt && (
                <span className="text-slate-500 dark:text-slate-400">
                  Trial ends {formatDateIN(subscription.trialEndsAt)}
                </span>
              )}
              {isOwnerPilotTester && (
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Subscription Billing is Coming Soon
                </span>
              )}
            </div>
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
              {isOwnerPilotTester
                ? "Welcome to PGMantra! You're among our first users helping us improve hostel management. Enjoy free access during the pilot testing period."
                : subscription.accessAllowed
                  ? 'Your organization currently has access. Online subscription payments are not enabled.'
                  : 'The trial has ended. Contact PGMantra support or open Subscription Billing to restore access.'}
            </p>
          </section>
        )}

        {activeTab === 'help' ? (
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                1. Adding Rooms, Beds &amp; Students
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                Open <strong>Manage Rooms</strong> to set up floors, room numbers, and beds. When a new student joins,
                tap <strong>Add Student</strong> to assign an empty bed and record monthly rent and security deposit.
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link
                  to="/dashboard/properties?tab=rooms"
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-slate-50 dark:border-slate-700 dark:text-emerald-400"
                >
                  Open Rooms &amp; Beds
                </Link>
                <Link
                  to="/dashboard/tenants?new=1"
                  className="inline-flex min-h-[40px] items-center rounded-lg bg-[#065F46] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#064E3B]"
                >
                  Add Student
                </Link>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                2. Recording Cash &amp; UPI Rent
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                Tap <strong>Record Rent</strong> on Home or open <strong>Rent</strong> to log full or partial Cash,
                UPI, or Bank payments. You can also send WhatsApp rent reminders with one tap.
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link
                  to="/dashboard/billing"
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-slate-50 dark:border-slate-700 dark:text-emerald-400"
                >
                  Open Rent &amp; Payments
                </Link>
                <Link
                  to="/dashboard/about"
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
                >
                  About PGMantra
                </Link>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                3. Move-Out &amp; Deposit Settlement
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                When a student leaves, open their profile under <strong>Students</strong> and complete move-out
                settlement. PGMantra automatically frees the bed while keeping all past rent invoices and receipts saved.
              </p>
              <div className="mt-4">
                <Link
                  to="/dashboard/tenants"
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-slate-50 dark:border-slate-700 dark:text-emerald-400"
                >
                  Open Students
                </Link>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                4. Complaints, Notices &amp; Reports
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                Check student complaints, answer room enquiries, post notices, and download monthly income and expense
                CSV reports anytime from the menu.
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link
                  to="/dashboard/complaints"
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-slate-50 dark:border-slate-700 dark:text-emerald-400"
                >
                  Open Complaints
                </Link>
                <Link
                  to="/dashboard/expenses"
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-slate-50 dark:border-slate-700 dark:text-emerald-400"
                >
                  Open Expenses &amp; Reports
                </Link>
              </div>
            </div>
          </div>
        ) : activeTab !== 'hostel' ? (
          <AccountSettingsPanel initialSection={activeTab === 'security' ? 'security' : 'profile'} />
        ) : (
          <>
            <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-white px-6 py-4 sm:flex-row sm:items-center dark:border-slate-800 dark:bg-slate-900">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  Language Preference
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">English / తెలుగు</p>
              </div>
              <LanguageSwitcher />
            </div>

            <form
              onSubmit={handleSaveOrg}
              className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
            >
              <div className="flex flex-col justify-between gap-2 border-b border-slate-200 pb-4 sm:flex-row sm:items-center dark:border-slate-800">
                <div>
                  <h2 className="font-display text-base font-semibold">{tHeading('heading.sectionHostelRules')}</h2>
                  <p className="text-xs text-slate-500">
                    {isOwner
                      ? 'Hostel contact details, rent rules, and payment instructions shown to your students.'
                      : 'Read-only for Managers. Ask the Hostel Owner to change these settings.'}
                  </p>
                </div>
                {isOwner && (
                  <button
                    type="submit"
                    disabled={saving}
                    className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
                  >
                    {saving ? 'Saving...' : 'Save Hostel Settings'}
                  </button>
                )}
              </div>

              <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium">Hostel / Business Name</label>
                  <input
                    disabled={!isOwner}
                    value={orgForm.name}
                    onChange={(e) => setOrgForm({ ...orgForm, name: e.target.value })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">Owner UPI ID (for Student Payments)</label>
                  <input
                    disabled={!isOwner}
                    value={orgForm.upiId}
                    onChange={(e) => {
                      const nextUpi = e.target.value;
                      setOrgForm((prev) => ({
                        ...prev,
                        upiId: nextUpi,
                        paymentMethods: prev.paymentMethods.map((item) =>
                          item.isDefault && (item.kind === 'UPI' || item.id === 'primary-upi')
                            ? { ...item, upiId: nextUpi }
                            : item
                        ),
                      }));
                    }}
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">UPI Account Name</label>
                  <input
                    disabled={!isOwner}
                    value={orgForm.upiPayeeName}
                    onChange={(e) => {
                      const nextPayee = e.target.value;
                      setOrgForm((prev) => ({
                        ...prev,
                        upiPayeeName: nextPayee,
                        paymentMethods: prev.paymentMethods.map((item) =>
                          item.isDefault ? { ...item, payeeName: nextPayee } : item
                        ),
                      }));
                    }}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">Hostel Contact Phone</label>
                  <input
                    disabled={!isOwner}
                    value={orgForm.phone}
                    onChange={(e) => setOrgForm({ ...orgForm, phone: e.target.value })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">Hostel Contact Email</label>
                  <input
                    disabled={!isOwner}
                    value={orgForm.email}
                    onChange={(e) => setOrgForm({ ...orgForm, email: e.target.value })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">Hostel Address</label>
                  <input
                    disabled={!isOwner}
                    value={orgForm.address}
                    onChange={(e) => setOrgForm({ ...orgForm, address: e.target.value })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">Rent Due Days</label>
                  <input
                    type="number"
                    disabled={!isOwner}
                    value={orgForm.dueDaysAfterInvoice}
                    onChange={(e) => setOrgForm({ ...orgForm, dueDaysAfterInvoice: Number(e.target.value) })}
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">Late Fee / Day (₹)</label>
                  <input
                    type="number"
                    disabled={!isOwner}
                    value={orgForm.lateFeePerDay}
                    onChange={(e) => setOrgForm({ ...orgForm, lateFeePerDay: Number(e.target.value) })}
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">Grace Days / Notice Days</label>
                  <div className="mt-1 grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      aria-label="Grace days"
                      disabled={!isOwner}
                      value={orgForm.graceDays}
                      onChange={(e) => setOrgForm({ ...orgForm, graceDays: Number(e.target.value) })}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                    <input
                      type="number"
                      aria-label="Notice period days"
                      disabled={!isOwner}
                      value={orgForm.noticePeriodDays}
                      onChange={(e) => setOrgForm({ ...orgForm, noticePeriodDays: Number(e.target.value) })}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium">GSTIN (Optional for Receipts)</label>
                  <input
                    disabled={!isOwner}
                    value={orgForm.gstin}
                    onChange={(e) => setOrgForm({ ...orgForm, gstin: e.target.value.toUpperCase() })}
                    placeholder="29ABCDE1234F1Z5"
                    maxLength={15}
                    className={`${inputClass} font-mono uppercase`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">GST Rate on Rent (%)</label>
                  <Select
                    disabled={!isOwner}
                    value={orgForm.gstRatePct}
                    onChange={(e) => setOrgForm({ ...orgForm, gstRatePct: Number(e.target.value) })}
                    className={inputClass}
                  >
                    <option value={0}>0% (No GST)</option>
                    <option value={5}>5% (2.5% CGST + 2.5% SGST)</option>
                    <option value={12}>12% (6% CGST + 6% SGST)</option>
                    <option value={18}>18% (9% CGST + 9% SGST)</option>
                  </Select>
                </div>
                <div>
                  <label className="block text-xs font-medium">Accent Color Hex</label>
                  <input
                    disabled={!isOwner}
                    value={orgForm.brandColor}
                    onChange={(e) => setOrgForm({ ...orgForm, brandColor: e.target.value })}
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div className="sm:col-span-2 lg:col-span-3 grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="org-bank-details" className="block text-xs font-medium">
                      Bank Transfer Details (Shown to Students)
                    </label>
                    <textarea
                      id="org-bank-details"
                      rows={2}
                      disabled={!isOwner}
                      value={orgForm.bankDetails}
                      onChange={(e) => setOrgForm({ ...orgForm, bankDetails: e.target.value })}
                      placeholder="Account Name, Bank Name, Account Number, IFSC Code"
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label htmlFor="org-payment-instructions" className="block text-xs font-medium">
                      Cash / Payment Instructions (Shown to Students)
                    </label>
                    <textarea
                      id="org-payment-instructions"
                      rows={2}
                      disabled={!isOwner}
                      value={orgForm.paymentInstructions}
                      onChange={(e) => setOrgForm({ ...orgForm, paymentInstructions: e.target.value })}
                      placeholder="e.g., Pay rent before the 5th via UPI or at the hostel office between 9 AM and 7 PM."
                      className={inputClass}
                    />
                  </div>
                </div>
                <div className="sm:col-span-2 lg:col-span-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-[#050A14]">
                  <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                    <div>
                      <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                        Tenant Portal Invite Delivery
                      </h3>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        Choose how student portal activation links are sent by default. WhatsApp works even when a student has no email.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          { id: 'WHATSAPP', label: 'WhatsApp (Recommended)' },
                          { id: 'EMAIL', label: 'Email' },
                          { id: 'BOTH', label: 'Both' },
                        ] as const
                      ).map((opt) => {
                        const selected = orgForm.defaultTenantInviteChannel === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={!isOwner}
                            onClick={() =>
                              setOrgForm((prev) => ({ ...prev, defaultTenantInviteChannel: opt.id }))
                            }
                            aria-pressed={selected}
                            className={`min-h-[38px] rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60 ${
                              selected
                                ? 'bg-[#065F46] text-white'
                                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* Saved Payment Accounts: Multiple UPI IDs, Bank Accounts & Uploaded QRs */}
              <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-[#050A14]">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                      Fail-Safe Payment Accounts (Multiple UPI IDs, 2+ Banks &amp; Uploaded QRs)
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Save backup UPI IDs, 2 bank accounts, or uploaded standee QR images with custom names. Select any account when collecting rent or let residents switch if a bank is busy.
                    </p>
                  </div>
                  {isOwner && orgForm.paymentMethods.length < MAX_ORGANIZATION_PAYMENT_METHODS && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => addPaymentAccount('UPI')}
                        className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-500/20 dark:border-emerald-400/40 dark:bg-emerald-500/15 dark:text-emerald-300"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Add UPI ID</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => addPaymentAccount('BANK')}
                        className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <Landmark className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Add Bank A/C</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => addPaymentAccount('QR')}
                        className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Upload QR</span>
                      </button>
                    </div>
                  )}
                </div>

                {orgForm.paymentMethods.length > 0 && (
                  <div className="mt-4 space-y-3">
                    {orgForm.paymentMethods.map((pm, idx) => (
                      <div
                        key={pm.id}
                        className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs dark:border-slate-800 dark:bg-slate-900/90"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5 dark:border-slate-800">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                              {pm.kind === 'UPI' ? 'UPI' : pm.kind === 'BANK' ? 'Bank Account' : 'Uploaded QR'}
                            </span>
                            {pm.isDefault && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                                <Star className="h-3 w-3" aria-hidden="true" />
                                Default
                              </span>
                            )}
                            {!pm.isActive && (
                              <span className="inline-flex items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                                Paused
                              </span>
                            )}
                          </div>
                          {isOwner && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {!pm.isDefault && pm.isActive && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updatePaymentMethods(
                                      orgForm.paymentMethods.map((item, i) => ({
                                        ...item,
                                        isDefault: i === idx,
                                      }))
                                    )
                                  }
                                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                                >
                                  Set Default
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  updatePaymentMethods(
                                    orgForm.paymentMethods.map((item, i) =>
                                      i === idx ? { ...item, isActive: !item.isActive } : item
                                    )
                                  )
                                }
                                className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                              >
                                {pm.isActive ? 'Pause' : 'Activate'}
                              </button>
                              {orgForm.paymentMethods.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updatePaymentMethods(orgForm.paymentMethods.filter((_, i) => i !== idx))
                                  }
                                  aria-label={`Remove ${pm.label}`}
                                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-300 dark:hover:bg-rose-950/40"
                                >
                                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                                  <span>Remove</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                              Saved Name *
                            </label>
                            <input
                              required
                              disabled={!isOwner}
                              value={pm.label}
                              onChange={(e) =>
                                updatePaymentMethods(
                                  orgForm.paymentMethods.map((item, i) =>
                                    i === idx ? { ...item, label: e.target.value } : item
                                  )
                                )
                              }
                              placeholder="e.g., HDFC Main / ICICI Backup"
                              className={inputClass}
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                              Account Holder / Payee Name
                            </label>
                            <input
                              disabled={!isOwner}
                              value={pm.payeeName || ''}
                              onChange={(e) =>
                                updatePaymentMethods(
                                  orgForm.paymentMethods.map((item, i) =>
                                    i === idx ? { ...item, payeeName: e.target.value } : item
                                  )
                                )
                              }
                              placeholder="e.g., Sri Sai Boys Hostel"
                              className={inputClass}
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                              UPI ID {pm.kind === 'UPI' ? '*' : '(Optional — enables dynamic QR)'}
                            </label>
                            <input
                              required={pm.kind === 'UPI'}
                              disabled={!isOwner}
                              value={pm.upiId || ''}
                              onChange={(e) =>
                                updatePaymentMethods(
                                  orgForm.paymentMethods.map((item, i) =>
                                    i === idx ? { ...item, upiId: e.target.value } : item
                                  )
                                )
                              }
                              placeholder="e.g., srisai@okhdfcbank"
                              className={`${inputClass} font-mono`}
                            />
                          </div>

                          {pm.kind === 'BANK' && (
                            <>
                              <div>
                                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                                  Bank Name
                                </label>
                                <input
                                  disabled={!isOwner}
                                  value={pm.bankName || ''}
                                  onChange={(e) =>
                                    updatePaymentMethods(
                                      orgForm.paymentMethods.map((item, i) =>
                                        i === idx ? { ...item, bankName: e.target.value } : item
                                      )
                                    )
                                  }
                                  placeholder="e.g., HDFC Bank"
                                  className={inputClass}
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                                  Account Number
                                </label>
                                <input
                                  disabled={!isOwner}
                                  value={pm.accountNumber || ''}
                                  onChange={(e) =>
                                    updatePaymentMethods(
                                      orgForm.paymentMethods.map((item, i) =>
                                        i === idx ? { ...item, accountNumber: e.target.value } : item
                                      )
                                    )
                                  }
                                  placeholder="Account number"
                                  className={`${inputClass} font-mono`}
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                                  IFSC Code
                                </label>
                                <input
                                  disabled={!isOwner}
                                  value={pm.ifsc || ''}
                                  onChange={(e) =>
                                    updatePaymentMethods(
                                      orgForm.paymentMethods.map((item, i) =>
                                        i === idx ? { ...item, ifsc: e.target.value.toUpperCase() } : item
                                      )
                                    )
                                  }
                                  placeholder="e.g., HDFC0001234"
                                  maxLength={11}
                                  className={`${inputClass} font-mono uppercase`}
                                />
                              </div>
                            </>
                          )}

                          {(pm.kind === 'QR' || Boolean(pm.qrImageUrl)) && (
                            <div className="sm:col-span-2 lg:col-span-3">
                              <FileUploadField
                                label="Upload Static Payment QR Image (PNG / JPG / WebP)"
                                category="PAYMENT_QR"
                                value={pm.qrImageUrl || null}
                                onChange={(url) =>
                                  updatePaymentMethods(
                                    orgForm.paymentMethods.map((item, i) =>
                                      i === idx ? { ...item, qrImageUrl: url || '' } : item
                                    )
                                  )
                                }
                                disabled={!isOwner}
                                allowRemove
                              />
                              {pm.qrImageUrl && (
                                <div className="mt-2">
                                  <AuthorizedImage
                                    src={pm.qrImageUrl}
                                    alt={`${pm.label} QR`}
                                    className="max-h-32 w-auto rounded-lg border border-slate-200 bg-white p-1.5 object-contain"
                                  />
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {isOwner && payoutDetailsChanged && (
                <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
                  <label htmlFor="org-payout-password" className="block text-xs font-semibold text-amber-950 dark:text-amber-200">
                    Current Password (Required to confirm UPI / GSTIN / Bank changes)
                  </label>
                  <input
                    id="org-payout-password"
                    type="password"
                    autoComplete="current-password"
                    value={settingsCurrentPassword}
                    onChange={(e) => setSettingsCurrentPassword(e.target.value)}
                    placeholder="Enter current password if set on this account"
                    className={inputClass}
                  />
                </div>
              )}
              {quota && (
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs dark:border-slate-800 dark:bg-[#050A14]">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Account Quota:{' '}
                    <strong>{isOwnerPilotTester ? 'Pilot Tester (Free Access)' : subscription?.status ?? 'ACTIVE'}</strong>
                  </span>
                  <span className="font-mono text-slate-600 tabular-nums dark:text-slate-400">
                    Hostels: {quota.propertiesCount} · Total Beds: {quota.bedsCount}
                  </span>
                </div>
              )}
            </form>

            {isOwner && (
              <>
                <div className="pg-card-static flex flex-wrap items-center justify-between gap-3 p-5">
                  <div>
                    <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                      {isTe ? 'పండుగ శుభాకాంక్షలు & సీజనల్ థీమ్స్' : 'Seasonal accents & wishes'}
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {isTe
                        ? 'పండుగ రోజుల్లో హెడర్ బ్యాక్‌డ్రాప్ మరియు శుభాకాంక్షల బ్యాడ్జ్‌ను చూపించు (సూచికలను తగ్గించవచ్చు).'
                        : 'Show quiet, non-overlapping seasonal header accents and festival wishes (turn off anytime for shared warden tablets).'}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={seasonalAccentsEnabled}
                    onClick={() => {
                      const next = !seasonalAccentsEnabled;
                      setSeasonalAccentsEnabled(next);
                      setFestivalThemesEnabled(next);
                      showToast(next ? 'Seasonal accents turned ON.' : 'Seasonal accents turned OFF.');
                    }}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                      seasonalAccentsEnabled ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                        seasonalAccentsEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
                <WhatsAppIntegrationCard />
                <div className="grid gap-6 lg:grid-cols-2">
                  <div className="pg-card-static p-6">
                    <div className="flex items-center justify-between pb-4">
                      <h2 className="font-display text-base font-semibold">Staff &amp; Hostel Managers</h2>
                      <button
                        type="button"
                        onClick={() => {
                          setInvitationUrl(null);
                          setShowInvite(true);
                        }}
                        className="pg-btn-primary min-h-[38px] gap-1 px-3 py-1.5 text-xs"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Add Staff</span>
                      </button>
                    </div>
                    <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
                      {pendingInvitations.map((inv) => (
                        <div key={`inv-${inv.id}`} className="flex items-center justify-between gap-3 py-3">
                          <div>
                            <p className="font-semibold text-slate-900 dark:text-white">
                              {inv.name} <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">Pending Invite</span>
                            </p>
                            <p className="text-slate-500">{inv.email}</p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={inviteActionId === inv.id}
                              onClick={() => void handleResendStaffInvite(inv.id)}
                              className="rounded border border-emerald-200 px-2 py-1 text-[11px] font-medium text-[#065F46] hover:bg-emerald-50 disabled:opacity-50 dark:border-emerald-900/60 dark:text-emerald-300"
                            >
                              {inviteActionId === inv.id ? 'Working...' : 'Resend'}
                            </button>
                            <button
                              type="button"
                              disabled={inviteActionId === inv.id}
                              onClick={() => void handleRevokeStaffInvite(inv.id)}
                              className="rounded border border-rose-200 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900/60 dark:text-rose-300"
                            >
                              Revoke
                            </button>
                          </div>
                        </div>
                      ))}
                      {staff.map((s) => (
                        <div key={s.id} className="flex items-center justify-between gap-3 py-3">
                          <div>
                            <p className="font-semibold text-slate-900 dark:text-white">{s.name}</p>
                            <p className="text-slate-500">
                              {s.email} {s.phone ? `· ${s.phone}` : ''}
                            </p>
                          </div>
                          <span className="font-mono font-semibold text-[#065F46] dark:text-emerald-400">{s.role}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-4">
                      <h2 className="font-display text-base font-semibold">Recent Activity &amp; Audit Log</h2>
                      <Link
                        to="/dashboard/logbook"
                        className="text-xs font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
                      >
                        Open Full Activity Logbook &rarr;
                      </Link>
                    </div>
                    <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
                      {auditLogs.map((log) => (
                        <div key={log.id} className="flex items-start justify-between gap-3 py-2.5">
                          <div className="min-w-0">
                            <p className="font-medium text-slate-800 dark:text-slate-200">
                              {log.description || log.action}
                            </p>
                            <p className="mt-0.5 text-slate-500">
                              {log.actorName} ({log.actorRole}) · {log.module || log.entityType}
                            </p>
                          </div>
                          <span
                            title={formatDateTimeIST(log.createdAt)}
                            className="shrink-0 text-slate-400 tabular-nums"
                          >
                            {formatLocalDateTime(log.createdAt)}
                          </span>
                        </div>
                      ))}
                      {auditLogs.length === 0 && (
                        <p className="py-4 text-center text-slate-500">No recent activity recorded yet.</p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Owner-Only Password Reset Support during Development/Testing */}
                <div className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex flex-col justify-between gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-center dark:border-slate-800">
                    <div>
                      <div className="flex items-center gap-2">
                        <KeyRound className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
                        <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                          Administrator Password Support (Testing)
                        </h2>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        Email recovery is disabled during testing. Hostel Owners can set a temporary password for
                        Managers and Residents in this organization.
                      </p>
                    </div>
                    <input
                      type="search"
                      aria-label="Search organization accounts"
                      value={adminUserSearch}
                      onChange={(e) => setAdminUserSearch(e.target.value)}
                      placeholder="Search by name, email, or phone"
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none sm:w-64 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>

                  <div className="mt-3 divide-y divide-slate-100 text-xs dark:divide-slate-800">
                    {filteredAdminUsers.length === 0 ? (
                      <p className="py-4 text-slate-500 dark:text-slate-400">
                        No matching manager or resident accounts in your organization.
                      </p>
                    ) : (
                      filteredAdminUsers.map((u) => (
                        <div key={u.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900 dark:text-white">{u.name}</p>
                            <p className="text-slate-500 dark:text-slate-400">
                              <span className="font-mono">{u.email}</span>
                              {u.phone ? ` · ${u.phone}` : ''}
                              {' · '}
                              <span>{u.role === 'MANAGER' ? 'Manager' : 'Resident'}</span>
                              {' · '}
                              <span>{u.hasPassword ? 'Password set' : 'No password set'}</span>
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setResetTarget({ id: u.id, name: u.name, email: u.email, role: u.role });
                              setAdminNewPassword('');
                              setAdminConfirmPassword('');
                            }}
                            aria-label={`Reset password for ${u.name}`}
                            className="shrink-0 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                          >
                            Reset Password
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </div>

      {showInvite && (
        <AccessibleModal
          open
          onClose={() => {
            setShowInvite(false);
            setInvitationUrl(null);
          }}
          ariaLabel="Invite Manager"
        >
          <form
            onSubmit={handleInviteStaff}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between pb-4">
              <h3 className="font-display text-lg font-semibold">              Invite Manager</h3>
              <button type="button" onClick={() => setShowInvite(false)} aria-label="Close modal">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium">Full Name</label>
                <input
                  required
                  value={inviteForm.name}
                  onChange={(e) => setInviteForm({ ...inviteForm, name: e.target.value })}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Email</label>
                <input
                  type="email"
                  required
                  value={inviteForm.email}
                  onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Mobile Number (optional)</label>
                <input
                  type="tel"
                  placeholder="9876543210"
                  value={inviteForm.phone}
                  onChange={(e) => setInviteForm({ ...inviteForm, phone: e.target.value })}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="manager-properties" className="block text-xs font-medium">Property access</label>
                <Select
                  id="manager-properties"
                  multiple
                  value={inviteForm.assignedPropertyIds.map(String)}
                  onChange={(event) =>
                    setInviteForm({
                      ...inviteForm,
                      assignedPropertyIds: Array.from(
                        event.currentTarget.selectedOptions,
                        (option) => Number(option.value)
                      ),
                    })
                  }
                  className={`${inputClass} min-h-24`}
                >
                  {managerProperties.map((property) => (
                    <option key={property.id} value={property.id}>
                      {property.name}
                    </option>
                  ))}
                </Select>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Hold Ctrl (Windows) or Command (Mac) to choose more than one.
                </p>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                The invited manager will set their password from a single-use link sent to this email.
              </p>
              {invitationUrl && (
                <div className="rounded-lg border border-teal-200 bg-emerald-50 p-3 dark:border-teal-900/60 dark:bg-teal-950/30">
                  <p className="text-xs font-semibold">Invitation link (email delivery is not configured)</p>
                  <div className="mt-2 flex gap-2">
                    <input readOnly value={invitationUrl} className={inputClass} aria-label="Invitation link" />
                    <button
                      type="button"
                      aria-label="Copy invitation link"
                      onClick={() => void navigator.clipboard.writeText(invitationUrl)}
                      className="rounded-lg border border-slate-200 px-3 dark:border-slate-700"
                    >
                      <Copy className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowInvite(false);
                  setInvitationUrl(null);
                }}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button type="submit" disabled={invitingStaff || Boolean(invitationUrl)} className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
                {invitingStaff ? 'Sending...' : 'Send Invitation'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {resetTarget && (
        <AccessibleModal
          open
          busy={adminResetBusy}
          onClose={() => setResetTarget(null)}
          ariaLabel="Set Temporary Password"
        >
          <form
            onSubmit={handleAdminResetPassword}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between pb-3">
              <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                Set Temporary Password
              </h3>
              <button type="button" onClick={() => setResetTarget(null)} aria-label="Close password reset modal">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Resetting password for <strong className="text-slate-900 dark:text-white">{resetTarget.name}</strong> (
              <span className="font-mono">{resetTarget.email}</span>). Active sessions for this account will be signed
              out immediately.
            </p>
            <div className="mt-4 space-y-3">
              <div>
                <label htmlFor="admin-reset-new-pwd" className="block text-xs font-medium">
                  New Temporary Password (min 12 characters)
                </label>
                <input
                  id="admin-reset-new-pwd"
                  type="password"
                  required
                  minLength={12}
                  maxLength={100}
                  value={adminNewPassword}
                  onChange={(e) => setAdminNewPassword(e.target.value)}
                  placeholder="Enter temporary password"
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="admin-reset-confirm-pwd" className="block text-xs font-medium">
                  Confirm Temporary Password
                </label>
                <input
                  id="admin-reset-confirm-pwd"
                  type="password"
                  required
                  minLength={12}
                  maxLength={100}
                  value={adminConfirmPassword}
                  onChange={(e) => setAdminConfirmPassword(e.target.value)}
                  placeholder="Re-enter temporary password"
                  className={inputClass}
                />
                {adminConfirmPassword.length > 0 && adminNewPassword !== adminConfirmPassword && (
                  <p className="mt-1 text-xs text-red-600">Passwords do not match</p>
                )}
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={adminResetBusy}
                className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
              >
                {adminResetBusy ? 'Updating...' : 'Set Temporary Password'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}
    </DashboardLayout>
  );
}
