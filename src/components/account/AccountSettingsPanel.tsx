import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  Mail,
  Monitor,
  Phone,
  ShieldCheck,
  Smartphone,
  Trash2,
  User,
} from 'lucide-react';
import { FileUploadField, type FileUploadFieldHandle } from '../ui/FileUploadField';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import { formatDateIN, formatIndianPhone } from '../../lib/format';
import {
  isFestivalThemesEnabled,
  setFestivalThemesEnabled,
} from '../../lib/festivals';
import {
  NotificationPrefsShape,
  sanitizeNotificationPrefs,
  validatePasswordChangeInput,
} from '../../lib/studentPortalHelpers';
import { AuthorizedImage } from '../ui/AuthorizedImage';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ErrorRetryCard } from '../ui/ErrorRetryCard';
import { PageSkeleton } from '../ui/PageSkeleton';

interface AccountDataResponse {
  profile: {
    id: number;
    name: string;
    email: string | null;
    phone: string;
    photoUrl: string | null;
    role: 'OWNER' | 'MANAGER' | 'TENANT';
    emailVerified: boolean;
    phoneVerified?: boolean;
    lastLoginAt: string | null;
    notificationPrefs: NotificationPrefsShape;
    rentReminderConsent?: { email: boolean; whatsapp: boolean };
    pendingEmail: string | null;
    pendingPhone: string | null;
    hasPassword: boolean;
    hasGoogleAuth?: boolean;
    signedInWithGoogle?: boolean;
    canResetWithoutCurrentPassword?: boolean;
  };
  sessions: Array<{
    id: number;
    sessionId: string;
    userAgent: string;
    ipAddress: string;
    createdAt: string;
    lastSeenAt: string;
    isCurrent: boolean;
  }>;
  securityLogs: Array<{
    id: number;
    action: string;
    entityType: string;
    createdAt: string;
  }>;
  authPolicy?: {
    emailVerificationEnabled: boolean;
    smsOtpEnabled: boolean;
    passwordResetEmailEnabled: boolean;
    forgotPasswordMessage: string;
  };
}

interface AccountSettingsPanelProps {
  initialSection?: 'profile' | 'security' | 'notifications';
}

interface ParsedUserAgentSummary {
  deviceLabel: string;
  browser: string;
  os: string | null;
  isMobile: boolean;
  rawUserAgent: string;
}

export function parseUserAgentSummary(userAgent?: string | null): ParsedUserAgentSummary {
  const rawUserAgent = String(userAgent || '').trim();
  if (!rawUserAgent) {
    return { deviceLabel: 'Web Browser', browser: 'Web Browser', os: null, isMobile: false, rawUserAgent: '' };
  }

  const isMobile = /Mobile|Android|iPhone|iPad|iPod|CriOS|FxiOS|EdgA|SamsungBrowser/i.test(rawUserAgent);

  let os: string | null = null;
  if (/iPhone/i.test(rawUserAgent)) os = 'iPhone';
  else if (/iPad/i.test(rawUserAgent)) os = 'iPad';
  else if (/Android/i.test(rawUserAgent)) os = 'Android';
  else if (/Windows/i.test(rawUserAgent)) os = 'Windows';
  else if (/CrOS/i.test(rawUserAgent)) os = 'Chromebook';
  else if (/Macintosh|Mac OS X/i.test(rawUserAgent)) os = 'Mac';
  else if (/Linux/i.test(rawUserAgent)) os = 'Linux';

  let browser = 'Web Browser';
  if (/SamsungBrowser/i.test(rawUserAgent)) {
    browser = 'Samsung Internet';
  } else if (/Edg(?:A|iOS)?\//i.test(rawUserAgent)) {
    browser = isMobile ? 'Edge Mobile' : 'Edge';
  } else if (/OPR\/|Opera/i.test(rawUserAgent)) {
    browser = isMobile ? 'Opera Mobile' : 'Opera';
  } else if (/FxiOS\/|Firefox\//i.test(rawUserAgent)) {
    browser = isMobile ? 'Firefox Mobile' : 'Firefox';
  } else if (/CriOS\/|Chrome\//i.test(rawUserAgent)) {
    browser = isMobile ? 'Chrome Mobile' : 'Chrome';
  } else if (/Safari\//i.test(rawUserAgent)) {
    browser = isMobile ? 'Safari Mobile' : 'Safari';
  } else if (!rawUserAgent.includes('/') && rawUserAgent.length <= 40) {
    browser = rawUserAgent;
  }

  const deviceLabel = os ? `${browser} on ${os}` : browser;
  return { deviceLabel, browser, os, isMobile, rawUserAgent };
}

function formatSecurityActionLabel(action: string): string {
  switch (action) {
    case 'PASSWORD_SET':
      return 'Account password set';
    case 'PASSWORD_CHANGED':
      return 'Password changed';
    case 'PASSWORD_RESET':
      return 'Password reset';
    case 'ADMIN_PASSWORD_RESET':
      return 'Temporary password set by administrator';
    case 'EMAIL_CHANGED':
      return 'Email address updated';
    case 'PHONE_CHANGED':
      return 'Mobile number updated';
    case 'OTHER_SESSIONS_REVOKED':
      return 'Logged out from other devices';
    case 'ALL_SESSIONS_REVOKED':
      return 'Logged out from all devices';
    case 'ACCOUNT_PROFILE_UPDATED':
      return 'Personal profile updated';
    case 'OWNER_REGISTERED':
      return 'Account created';
    case 'TENANT_OTP_VERIFIED':
      return 'Account verified';
    case 'STUDENT_MOVE_OUT_REQUESTED':
      return 'Move-out request submitted';
    case 'ACCOUNT_DELETE_OTP_REQUESTED':
      return 'Account deletion OTP requested';
    case 'ACCOUNT_DELETED':
      return 'Account permanently deleted';
    default:
      return action.replace(/_/g, ' ').toLowerCase();
  }
}

export function AccountSettingsPanel({ initialSection = 'profile' }: AccountSettingsPanelProps) {
  const { authPolicy: contextPolicy, googleAuthEnabled, linkGoogleAccount, refreshSession, applySessionToken, logoutAll } = useAuth();
  const { language } = useLanguage();
  const isTe = language === 'te';
  const { showToast } = useToast();
  const [expandedSessionIds, setExpandedSessionIds] = useState<Record<number, boolean>>({});
  const [linkingGoogle, setLinkingGoogle] = useState(false);

  const [section, setSection] = useState<'profile' | 'security' | 'notifications'>(initialSection);
  const [data, setData] = useState<AccountDataResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [accountError, setAccountError] = useState<string | null>(null);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  // Personal Profile state
  const [name, setName] = useState('');
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const photoUploadRef = useRef<FileUploadFieldHandle | null>(null);

  // Two-step Email Change state
  const [emailChangeOpen, setEmailChangeOpen] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailResendCooldown, setEmailResendCooldown] = useState(0);
  const [emailChangeFeedback, setEmailChangeFeedback] = useState<{ kind: 'error' | 'info'; message: string } | null>(null);

  // Two-step Phone Change state
  const [phoneChangeOpen, setPhoneChangeOpen] = useState(false);
  const [newPhone, setNewPhone] = useState('');
  const [phonePassword, setPhonePassword] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [phoneBusy, setPhoneBusy] = useState(false);

  // Delete Account with OTP state
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteStep, setDeleteStep] = useState<'IDLE' | 'OTP_SENT'>('IDLE');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteOtp, setDeleteOtp] = useState('');
  const [deleteConfirmPhrase, setDeleteConfirmPhrase] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteFeedback, setDeleteFeedback] = useState<{ kind: 'error' | 'info'; message: string } | null>(null);

  // Change Password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showCurrentPwd, setShowCurrentPwd] = useState(false);
  const [showNewPwd, setShowNewPwd] = useState(false);
  const [showConfirmPwd, setShowConfirmPwd] = useState(false);
  const [changingPwd, setChangingPwd] = useState(false);

  // Notification preferences
  const [notifPrefs, setNotifPrefs] = useState<NotificationPrefsShape>(sanitizeNotificationPrefs(null));
  const [savingNotifs, setSavingNotifs] = useState(false);
  const [rentReminderConsent, setRentReminderConsent] = useState({ email: false, whatsapp: false });
  const [seasonalAccentsEnabled, setSeasonalAccentsEnabled] = useState(() => isFestivalThemesEnabled());
  const [savingConsent, setSavingConsent] = useState(false);

  // Sessions
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [confirmLogoutAllOpen, setConfirmLogoutAllOpen] = useState(false);
  const [loggingOutAll, setLoggingOutAll] = useState(false);

  const loadAccount = useCallback(async () => {
    setLoading(true);
    setAccountError(null);
    try {
      const res = await apiFetch<AccountDataResponse>('/api/account');
      setData(res);
      setName(res.profile.name || '');
      setPhotoUrl(res.profile.photoUrl || null);
      setNotifPrefs(sanitizeNotificationPrefs(res.profile.notificationPrefs));
      setRentReminderConsent(res.profile.rentReminderConsent || { email: false, whatsapp: false });
    } catch (err: any) {
      const msg = err.message || 'Could not load account details';
      setAccountError(msg);
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadAccount();
  }, [loadAccount]);

  useEffect(() => {
    if (emailResendCooldown <= 0) return;
    const timer = globalThis.setInterval(() => {
      setEmailResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => globalThis.clearInterval(timer);
  }, [emailResendCooldown > 0]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingProfile || uploadingPhoto) return;
    setSavingProfile(true);
    try {
      await apiFetch('/api/account/profile', {
        method: 'PATCH',
        body: JSON.stringify({ name: name.trim(), photoUrl }),
      });
      photoUploadRef.current?.markCommitted();
      showToast('Personal profile updated');
      await Promise.all([refreshSession(), loadAccount()]);
    } catch (err: any) {
      showToast(err.message || 'Could not update personal profile', 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleRequestEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailBusy(true);
    setEmailChangeFeedback(null);
    try {
      const res = await apiFetch<{ message: string; directUpdate?: boolean }>('/api/account/email-change/request', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: emailPassword, newEmail: newEmail.trim() }),
      });
      showToast(res.message, res.directUpdate ? 'success' : 'info');
      setEmailCode('');
      if (res.directUpdate) {
        setEmailChangeOpen(false);
        setNewEmail('');
        setEmailPassword('');
        setEmailResendCooldown(0);
        await Promise.all([refreshSession(), loadAccount()]);
      } else {
        setEmailResendCooldown(30);
        setEmailChangeFeedback({ kind: 'info', message: res.message });
        await loadAccount();
      }
    } catch (err: any) {
      const msg = err.message || 'Could not update email address';
      setEmailChangeFeedback({ kind: 'error', message: msg });
      showToast(msg, 'error');
    } finally {
      setEmailBusy(false);
    }
  };

  const handleResendEmailChangeOtp = async () => {
    if (emailBusy || emailResendCooldown > 0) return;
    const targetEmail = (newEmail.trim() || data?.profile.pendingEmail || '').trim();
    if (!targetEmail) {
      const msg = 'Enter your new email address before requesting a verification code.';
      setEmailChangeFeedback({ kind: 'error', message: msg });
      showToast(msg, 'error');
      return;
    }
    if (data?.profile.hasPassword && !emailPassword) {
      setNewEmail(targetEmail);
      setEmailChangeOpen(true);
      const msg = 'Enter your current password above to resend the email verification code.';
      setEmailChangeFeedback({ kind: 'error', message: msg });
      showToast(msg, 'error');
      window.setTimeout(() => {
        document.getElementById('acc-email-cur-pwd')?.focus();
      }, 0);
      return;
    }

    setEmailBusy(true);
    setEmailChangeFeedback(null);
    try {
      const res = await apiFetch<{ message: string; directUpdate?: boolean }>('/api/account/email-change/request', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: emailPassword, newEmail: targetEmail }),
      });
      showToast(res.message, 'info');
      setEmailCode('');
      if (!res.directUpdate) {
        setEmailResendCooldown(30);
        setEmailChangeFeedback({ kind: 'info', message: res.message });
      }
      await loadAccount();
    } catch (err: any) {
      const msg = err.message || 'Could not resend verification code';
      setEmailChangeFeedback({ kind: 'error', message: msg });
      showToast(msg, 'error');
    } finally {
      setEmailBusy(false);
    }
  };

  const handleConfirmEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailBusy(true);
    setEmailChangeFeedback(null);
    try {
      const res = await apiFetch<{ message: string }>('/api/account/email-change/confirm', {
        method: 'POST',
        body: JSON.stringify({ code: emailCode.trim() }),
      });
      showToast(res.message);
      setEmailChangeOpen(false);
      setNewEmail('');
      setEmailPassword('');
      setEmailCode('');
      setEmailResendCooldown(0);
      await Promise.all([refreshSession(), loadAccount()]);
    } catch (err: any) {
      const msg = err.message || 'Invalid verification code';
      setEmailChangeFeedback({ kind: 'error', message: msg });
      showToast(msg, 'error');
    } finally {
      setEmailBusy(false);
    }
  };

  const handleRequestPhoneChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPhoneBusy(true);
    try {
      const res = await apiFetch<{ message: string; directUpdate?: boolean }>('/api/account/phone-change/request', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: phonePassword, newPhone: newPhone.trim() }),
      });
      showToast(res.message, res.directUpdate ? 'success' : 'info');
      setPhoneCode('');
      if (res.directUpdate) {
        setPhoneChangeOpen(false);
        setNewPhone('');
        setPhonePassword('');
        await Promise.all([refreshSession(), loadAccount()]);
      } else {
        await loadAccount();
      }
    } catch (err: any) {
      showToast(err.message || 'Could not update mobile number', 'error');
    } finally {
      setPhoneBusy(false);
    }
  };

  const handleConfirmPhoneChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPhoneBusy(true);
    try {
      const res = await apiFetch<{ message: string }>('/api/account/phone-change/confirm', {
        method: 'POST',
        body: JSON.stringify({ code: phoneCode.trim() }),
      });
      showToast(res.message);
      setPhoneChangeOpen(false);
      setNewPhone('');
      setPhonePassword('');
      setPhoneCode('');
      await Promise.all([refreshSession(), loadAccount()]);
    } catch (err: any) {
      showToast(err.message || 'Invalid verification code', 'error');
    } finally {
      setPhoneBusy(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const directReset = Boolean(data?.profile.canResetWithoutCurrentPassword);
    const check = validatePasswordChangeInput({
      currentPassword,
      newPassword,
      confirmNewPassword,
      requireCurrentPassword: !directReset,
    });
    if (!check.valid) {
      showToast(check.message || 'Check password fields', 'error');
      return;
    }

    setChangingPwd(true);
    try {
      const res = await apiFetch<{ message: string; token?: string; cookieOnly?: boolean }>(
        '/api/account/change-password',
        {
          method: 'POST',
          body: JSON.stringify({
            ...(directReset ? {} : { currentPassword }),
            newPassword,
            confirmNewPassword,
          }),
        }
      );
      applySessionToken(res.token, res.cookieOnly);
      showToast(res.message);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      await loadAccount();
    } catch (err: any) {
      showToast(err.message || 'Could not update password', 'error');
    } finally {
      setChangingPwd(false);
    }
  };

  const handleRevokeOtherSessions = async () => {
    setRevokingOthers(true);
    try {
      const res = await apiFetch<{ message: string; token?: string; cookieOnly?: boolean }>(
        '/api/account/sessions/revoke-others',
        { method: 'POST' }
      );
      applySessionToken(res.token, res.cookieOnly);
      showToast(res.message);
      await loadAccount();
    } catch (err: any) {
      showToast(err.message || 'Could not revoke sessions', 'error');
    } finally {
      setRevokingOthers(false);
    }
  };

  const handleLogoutAllDevices = async () => {
    setLoggingOutAll(true);
    try {
      await logoutAll();
      setConfirmLogoutAllOpen(false);
      showToast('Signed out from all devices');
    } catch (err: any) {
      showToast(err.message || 'Could not log out from all devices', 'error');
    } finally {
      setLoggingOutAll(false);
    }
  };

  const handleSaveNotifs = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingNotifs(true);
    try {
      const res = await apiFetch<{ notificationPrefs: NotificationPrefsShape }>('/api/account/notifications', {
        method: 'PATCH',
        body: JSON.stringify({
          hostelNotices: notifPrefs.hostelNotices,
          rentReminders: notifPrefs.rentReminders,
          complaintUpdates: notifPrefs.complaintUpdates,
        }),
      });
      setNotifPrefs(sanitizeNotificationPrefs(res.notificationPrefs));
      showToast('Notification preferences saved');
    } catch (err: any) {
      showToast(err.message || 'Could not save preferences', 'error');
    } finally {
      setSavingNotifs(false);
    }
  };

  const handleSaveRentReminderConsent = async () => {
    setSavingConsent(true);
    try {
      const res = await apiFetch<{ rentReminderConsent: { email: boolean; whatsapp: boolean } }>(
        '/api/account/rent-reminder-consent',
        {
          method: 'PATCH',
          body: JSON.stringify(rentReminderConsent),
        }
      );
      setRentReminderConsent(res.rentReminderConsent);
      showToast('Rent reminder consent saved');
    } catch (err: any) {
      showToast(err.message || 'Could not save rent reminder consent', 'error');
    } finally {
      setSavingConsent(false);
    }
  };

  const inputClass =
    'mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/15 dark:border-slate-700/80 dark:bg-[#050A14] dark:text-slate-100';

  if (loading) {
    return <PageSkeleton variant="detail" rows={4} label="Loading account settings" />;
  }

  if (accountError || !data) {
    return (
      <ErrorRetryCard
        title="Unable to load account settings"
        message={accountError || 'Your account details could not be loaded.'}
        onRetry={() => void loadAccount()}
      />
    );
  }

  const { profile, sessions, securityLogs } = data;
  const emailVerificationEnabled = data.authPolicy?.emailVerificationEnabled ?? contextPolicy.emailVerificationEnabled;
  const smsOtpEnabled = data.authPolicy?.smsOtpEnabled ?? contextPolicy.smsOtpEnabled;
  const initials = (profile.name || 'U')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  return (
    <div className="min-w-0 space-y-6 overflow-x-clip">
      {/* Sub-section Tabs */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setSection('profile')}
          className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
            section === 'profile'
              ? 'bg-[#065F46] text-white'
              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
        >
          <User className="h-3.5 w-3.5" />
          <span>Personal Profile &amp; Contact</span>
        </button>
        <button
          type="button"
          onClick={() => setSection('security')}
          className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
            section === 'security'
              ? 'bg-[#065F46] text-white'
              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          <span>Password &amp; Security</span>
        </button>
        <button
          type="button"
          onClick={() => setSection('notifications')}
          className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
            section === 'notifications'
              ? 'bg-[#065F46] text-white'
              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
        >
          <Bell className="h-3.5 w-3.5" />
          <span>Notifications</span>
        </button>
      </div>

      <div className={section === 'profile' ? 'space-y-6' : 'hidden'}>
          {/* Personal Profile Card */}
          <form
            onSubmit={handleSaveProfile}
            className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex flex-col justify-between gap-2 border-b border-slate-200 pb-4 sm:flex-row sm:items-center dark:border-slate-800">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Personal Account Profile
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Your personal login name and photo. Changes here never alter hostel business or UPI settings.
                </p>
              </div>
              <span className="font-mono text-xs font-semibold text-[#065F46] dark:text-emerald-400">
                Role:{' '}
                {profile.role === 'OWNER'
                  ? 'Hostel Owner'
                  : profile.role === 'MANAGER'
                    ? 'Manager'
                    : 'Resident'}
              </span>
            </div>

            <div className="mt-5 flex flex-col gap-5 sm:flex-row sm:items-center">
              <div className="flex items-center gap-4">
                <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full border border-slate-200 bg-emerald-50 text-lg font-bold text-teal-800 dark:border-slate-700 dark:bg-teal-950/60 dark:text-emerald-300">
                  <AuthorizedImage
                    src={photoUrl}
                    alt={profile.name}
                    className="h-full w-full object-cover"
                    fallback={<span>{initials}</span>}
                  />
                </div>
                <div>
                  <FileUploadField
                    ref={photoUploadRef}
                    label="Change Photo"
                    category="PROFILE_AVATAR"
                    variant="compact"
                    value={photoUrl}
                    onChange={(url) => {
                      setPhotoUrl(url);
                      if (url) showToast('Profile photo uploaded. Save your profile to apply.');
                    }}
                    helperText="JPG, PNG, or WebP under 5 MB."
                    onBusyChange={setUploadingPhoto}
                    disabled={savingProfile}
                    allowRemove
                  />
                </div>
              </div>
            </div>

            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="acc-full-name" className="block text-xs font-medium">
                  Full Name *
                </label>
                <input
                  id="acc-full-name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Last Sign-In</label>
                <input
                  disabled
                  value={profile.lastLoginAt ? formatDateIN(profile.lastLoginAt) : 'Current active session'}
                  className={`${inputClass} cursor-not-allowed opacity-70`}
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end">
              <button
                type="submit"
                disabled={savingProfile || uploadingPhoto}
                className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
              >
                {savingProfile ? 'Saving...' : 'Save Personal Profile'}
              </button>
            </div>
          </form>

          {/* Verified Email & Mobile Contact Verification */}
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Email Card */}
            <div className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Mail className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
                    <h3 className="font-display text-sm font-semibold">Login Email Address</h3>
                  </div>
                  <p className="mt-1.5 font-mono text-sm font-medium text-slate-900 dark:text-white">
                    {profile.email || 'Not added yet'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {!profile.email
                      ? 'Add an email to enable Google Sign-In and email password resets'
                      : emailVerificationEnabled
                        ? profile.emailVerified
                          ? 'Verified for sign-in and password reset'
                          : 'Verification pending'
                        : 'Email verification is disabled during testing'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEmailChangeOpen((v) => !v)}
                  className="shrink-0 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  {emailChangeOpen ? 'Cancel' : profile.email ? 'Change Email' : 'Add Email'}
                </button>
              </div>

              {(emailChangeOpen || (emailVerificationEnabled && profile.pendingEmail)) && (
                <div className="mt-4 space-y-4 border-t border-slate-200 pt-4 dark:border-slate-800">
                  <form onSubmit={handleRequestEmailChange} className="space-y-3">
                    <div>
                      <label htmlFor="acc-new-email" className="block text-xs font-medium">
                        New Email Address
                      </label>
                      <input
                        id="acc-new-email"
                        type="email"
                        required
                        value={newEmail}
                        onChange={(e) => setNewEmail(e.target.value)}
                        placeholder="newemail@example.com"
                        className={inputClass}
                      />
                    </div>
                    {profile.hasPassword && (
                      <div>
                        <label htmlFor="acc-email-cur-pwd" className="block text-xs font-medium">
                          Current Password
                        </label>
                        <input
                          id="acc-email-cur-pwd"
                          type="password"
                          required
                          value={emailPassword}
                          onChange={(e) => setEmailPassword(e.target.value)}
                          placeholder="Confirm your current password"
                          className={inputClass}
                        />
                        </div>
                    )}
                    <button
                      type="submit"
                      disabled={emailBusy}
                      className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 dark:bg-[#065F46] dark:hover:bg-[#064E3B]"
                    >
                      {emailBusy
                        ? 'Updating...'
                        : emailVerificationEnabled
                          ? 'Send Verification Code'
                          : 'Update Email'}
                    </button>
                  </form>

                  {emailChangeFeedback && (
                    <div
                      role={emailChangeFeedback.kind === 'error' ? 'alert' : 'status'}
                      className={`rounded-lg border px-3 py-2 text-xs ${
                        emailChangeFeedback.kind === 'error'
                          ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300'
                          : 'border-teal-200 bg-teal-50 text-teal-900 dark:border-teal-900/60 dark:bg-teal-950/40 dark:text-teal-200'
                      }`}
                    >
                      {emailChangeFeedback.message}
                    </div>
                  )}

                  {emailVerificationEnabled && profile.pendingEmail && (
                    <form
                      onSubmit={handleConfirmEmailChange}
                      className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950"
                    >
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        Enter the 6-digit verification code for{' '}
                        <strong className="font-mono text-slate-900 dark:text-white">{profile.pendingEmail}</strong>:
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <input
                          required
                          maxLength={6}
                          value={emailCode}
                          onChange={(e) => setEmailCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          placeholder="6-digit code"
                          className="w-36 rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm tracking-widest focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                        />
                        <button
                          type="submit"
                          disabled={emailBusy || emailCode.length !== 6}
                          className="rounded-lg bg-[#065F46] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
                        >
                          Confirm New Email
                        </button>
                        <button
                          type="button"
                          disabled={emailBusy || emailResendCooldown > 0}
                          onClick={() => void handleResendEmailChangeOtp()}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          {emailBusy
                            ? 'Sending...'
                            : emailResendCooldown > 0
                              ? `Resend Code (${emailResendCooldown}s)`
                              : 'Resend Code'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>

            {/* Phone Card */}
            <div className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Phone className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
                    <h3 className="font-display text-sm font-semibold">Mobile Number</h3>
                  </div>
                  <p className="mt-1.5 font-mono text-sm font-medium text-slate-900 dark:text-white">
                    {profile.phone ? formatIndianPhone(profile.phone) : 'Not added yet'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Used for sign-in and hostel contact updates.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPhoneChangeOpen((v) => !v)}
                  className="shrink-0 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  {phoneChangeOpen ? 'Cancel' : 'Change Mobile'}
                </button>
              </div>

              {(phoneChangeOpen || (smsOtpEnabled && profile.pendingPhone)) && (
                <div className="mt-4 space-y-4 border-t border-slate-200 pt-4 dark:border-slate-800">
                  <form onSubmit={handleRequestPhoneChange} className="space-y-3">
                    <div>
                      <label htmlFor="acc-new-phone" className="block text-xs font-medium">
                        New 10-Digit Mobile Number
                      </label>
                      <input
                        id="acc-new-phone"
                        type="tel"
                        required
                        value={newPhone}
                        onChange={(e) => setNewPhone(e.target.value)}
                        placeholder="+91 98765 43210"
                        className={inputClass}
                      />
                    </div>
                    {profile.hasPassword && (
                      <div>
                        <label htmlFor="acc-phone-cur-pwd" className="block text-xs font-medium">
                          Current Password
                        </label>
                        <input
                          id="acc-phone-cur-pwd"
                          type="password"
                          required
                          value={phonePassword}
                          onChange={(e) => setPhonePassword(e.target.value)}
                          placeholder="Confirm your current password"
                          className={inputClass}
                        />
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={phoneBusy}
                      className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 dark:bg-[#065F46] dark:hover:bg-[#064E3B]"
                    >
                      {phoneBusy
                        ? 'Updating...'
                        : smsOtpEnabled
                          ? 'Send Verification Code'
                          : 'Update Mobile'}
                    </button>
                  </form>

                  {smsOtpEnabled && profile.pendingPhone && (
                    <form
                      onSubmit={handleConfirmPhoneChange}
                      className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950"
                    >
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        Enter the 6-digit verification code for{' '}
                        <strong className="font-mono text-slate-900 dark:text-white">+91 {profile.pendingPhone}</strong>:
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <input
                          required
                          maxLength={6}
                          value={phoneCode}
                          onChange={(e) => setPhoneCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          placeholder="6-digit code"
                          className="w-36 rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm tracking-widest focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                        />
                        <button
                          type="submit"
                          disabled={phoneBusy || phoneCode.length !== 6}
                          className="rounded-lg bg-[#065F46] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
                        >
                          Confirm Mobile Number
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Google Account Linking Card */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  Google Sign-In Account
                </h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {profile.hasGoogleAuth
                    ? 'Your Google account is linked. You can sign in using Continue with Google or your mobile/email password.'
                    : 'Link your Google account so you can log in with 1 tap via Continue with Google.'}
                </p>
              </div>
              {profile.hasGoogleAuth ? (
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-[#065F46] dark:text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Google Linked</span>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={!googleAuthEnabled || !linkGoogleAccount || linkingGoogle}
                  onClick={() => {
                    if (!linkGoogleAccount || linkingGoogle) return;
                    setLinkingGoogle(true);
                    void linkGoogleAccount()
                      .then((res) => {
                        showToast(res.message);
                        return loadAccount();
                      })
                      .catch((err: any) => {
                        showToast(err?.message || 'Could not link Google account', 'error');
                      })
                      .finally(() => setLinkingGoogle(false));
                  }}
                  className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                >
                  <span>{linkingGoogle ? 'Linking Google...' : 'Link Google Account'}</span>
                </button>
              )}
            </div>
          </div>
      </div>

      {section === 'security' && (
        <div className="grid min-w-0 gap-6 lg:grid-cols-12">
          {/* Set / Reset / Change Password Card */}
          <form
            onSubmit={handleChangePassword}
            className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white p-4 sm:p-6 lg:col-span-5 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center gap-2 border-b border-slate-200 pb-4 dark:border-slate-800">
              <KeyRound className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
              <div>
                <h2 className="font-display text-base font-semibold">
                  {!profile.hasPassword
                    ? 'Set Account Password'
                    : profile.signedInWithGoogle
                      ? 'Reset Account Password'
                      : 'Change Password'}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {!profile.hasPassword
                    ? 'Create a password so you can also sign in with email or mobile. Other devices will be logged out.'
                    : profile.signedInWithGoogle
                      ? 'Verified via your active Google Sign-In session. Set a new password directly without an OTP.'
                      : 'Other signed-in devices will be logged out automatically.'}
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-3.5">
              {!profile.canResetWithoutCurrentPassword && (
                <div>
                  <label htmlFor="sec-cur-pwd" className="block text-xs font-medium">
                    Current Password *
                  </label>
                  <div className="relative">
                    <input
                      id="sec-cur-pwd"
                      type={showCurrentPwd ? 'text' : 'password'}
                      required
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="Enter current password"
                      className={`${inputClass} pr-10`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowCurrentPwd((v) => !v)}
                      aria-label={showCurrentPwd ? 'Hide current password' : 'Show current password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    >
                      {showCurrentPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="sec-new-pwd" className="block text-xs font-medium">
                  New Password (min 12 characters) *
                </label>
                <div className="relative">
                  <input
                    id="sec-new-pwd"
                    type={showNewPwd ? 'text' : 'password'}
                    required
                    minLength={12}
                    maxLength={100}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Enter new password"
                    className={`${inputClass} pr-10`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPwd((v) => !v)}
                    aria-label={showNewPwd ? 'Hide new password' : 'Show new password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    {showNewPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="sec-cfm-pwd" className="block text-xs font-medium">
                  Confirm New Password *
                </label>
                <div className="relative">
                  <input
                    id="sec-cfm-pwd"
                    type={showConfirmPwd ? 'text' : 'password'}
                    required
                    minLength={12}
                    maxLength={100}
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="Re-enter new password"
                    className={`${inputClass} pr-10`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPwd((v) => !v)}
                    aria-label={showConfirmPwd ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    {showConfirmPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {confirmNewPassword.length > 0 && newPassword !== confirmNewPassword && (
                  <p className="mt-1 text-xs text-red-600">Passwords do not match</p>
                )}
              </div>

              <button
                type="submit"
                disabled={changingPwd}
                className="mt-2 w-full rounded-lg bg-[#065F46] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
              >
                {changingPwd
                  ? 'Updating Password...'
                  : !profile.hasPassword
                    ? 'Set Password'
                    : profile.signedInWithGoogle
                      ? 'Reset Password'
                      : 'Update Password'}
              </button>
            </div>
          </form>

          {/* Active Sessions & Recent Security Events */}
          <div className="min-w-0 space-y-6 lg:col-span-7">
            <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex min-w-0 flex-col gap-3 overflow-hidden border-b border-slate-200 pb-4 dark:border-slate-800">
                <div className="min-w-0">
                  <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                    {isTe ? 'యాక్టివ్ పరికరాలు & సెషన్లు' : 'Active Devices & Sessions'}
                  </h2>
                  <p className="mt-1 break-words text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                    {isTe
                      ? 'ఇతర బ్రౌజర్లు లేదా ఫోన్ల నుండి సైన్ అవుట్ చేయండి, లేదా ఈ పరికరంతో సహా అన్ని సెషన్లను ముగించండి.'
                      : 'Sign out all other browsers or phones, or end every session including this device.'}
                  </p>
                </div>
                <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={handleRevokeOtherSessions}
                    disabled={revokingOthers || loggingOutAll}
                    className="inline-flex min-h-[44px] w-full min-w-0 items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-center text-xs font-semibold text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 disabled:opacity-60 sm:min-h-[38px] dark:border-slate-700 dark:text-slate-200 dark:hover:bg-emerald-950/35 dark:hover:text-emerald-300"
                  >
                    <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 leading-snug">
                      {revokingOthers
                        ? isTe
                          ? 'సైన్ అవుట్ అవుతోంది...'
                          : 'Signing out...'
                        : isTe
                          ? 'ఇతర పరికరాల నుండి లాగ్ అవుట్'
                          : 'Log out from other devices'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmLogoutAllOpen(true)}
                    disabled={revokingOthers || loggingOutAll}
                    className="inline-flex min-h-[44px] w-full min-w-0 items-center justify-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-center text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-60 sm:min-h-[38px] dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/70"
                  >
                    <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 leading-snug">
                      {loggingOutAll
                        ? isTe
                          ? 'సైన్ అవుట్ అవుతోంది...'
                          : 'Signing out...'
                        : isTe
                          ? 'అన్ని పరికరాల నుండి లాగ్ అవుట్'
                          : 'Log out from all devices'}
                    </span>
                  </button>
                </div>
              </div>

              <div className="mt-3 divide-y divide-slate-100 text-xs dark:divide-slate-800">
                {sessions.length === 0 ? (
                  <p className="py-3 text-slate-500">
                    {isTe ? 'ప్రస్తుత బ్రౌజర్ సెషన్ యాక్టివ్‌గా ఉంది.' : 'Current browser session active.'}
                  </p>
                ) : (
                  sessions.map((s) => {
                    const summary = parseUserAgentSummary(s.userAgent);
                    const uaExpanded = Boolean(expandedSessionIds[s.id]);
                    const DeviceIcon = summary.isMobile ? Smartphone : Monitor;
                    return (
                      <div key={s.id} className="min-w-0 py-3">
                        <div className="flex min-w-0 items-start justify-between gap-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 items-center gap-2">
                              <DeviceIcon className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                              <p className="min-w-0 truncate text-sm font-medium text-slate-900 dark:text-white">
                                {summary.deviceLabel}
                              </p>
                            </div>
                            <p className="mt-0.5 break-words text-xs text-slate-500 dark:text-slate-400">
                              {isTe ? 'చివరి యాక్టివ్' : 'Last active'}: {formatDateIN(s.lastSeenAt)}
                              {s.ipAddress ? ` · ${s.ipAddress}` : ''}
                            </p>
                            {summary.rawUserAgent && summary.rawUserAgent !== summary.deviceLabel && (
                              <div className="mt-1.5 min-w-0">
                                <button
                                  type="button"
                                  aria-expanded={uaExpanded}
                                  onClick={() =>
                                    setExpandedSessionIds((prev) => ({
                                      ...prev,
                                      [s.id]: !prev[s.id],
                                    }))
                                  }
                                  className="inline-flex min-h-[28px] max-w-full min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                                >
                                  <span className="min-w-0 truncate">
                                    {uaExpanded
                                      ? isTe
                                        ? 'వివరాలు దాచు'
                                        : 'Hide browser details'
                                      : summary.rawUserAgent}
                                  </span>
                                  <ChevronDown
                                    className={`h-3 w-3 shrink-0 transition-transform ${uaExpanded ? 'rotate-180' : ''}`}
                                    aria-hidden="true"
                                  />
                                </button>
                                {uaExpanded && (
                                  <p className="mt-1 break-all rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-950/70 dark:text-slate-300">
                                    {summary.rawUserAgent}
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                          {s.isCurrent ? (
                            <span className="inline-flex shrink-0 items-center rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                              {isTe ? 'ప్రస్తుత పరికరం' : 'Current device'}
                            </span>
                          ) : (
                            <span className="inline-flex shrink-0 items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300">
                              {isTe ? 'యాక్టివ్' : 'Active'}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="border-b border-slate-200 pb-3 font-display text-base font-semibold dark:border-slate-800">
                Recent Account Security Activity
              </h2>
              <div className="mt-2 divide-y divide-slate-100 text-xs dark:divide-slate-800">
                {securityLogs.length === 0 ? (
                  <p className="py-3 text-slate-500">No recent security changes recorded.</p>
                ) : (
                  securityLogs.map((log) => (
                    <div key={log.id} className="flex items-center justify-between gap-3 py-2.5">
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        {formatSecurityActionLabel(log.action)}
                      </span>
                      <span className="shrink-0 text-slate-400 tabular-nums">{formatDateIN(log.createdAt)}</span>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Danger Zone: OTP-Verified Account Deletion for Owners & Tenants */}
            <div className="min-w-0 overflow-hidden rounded-xl border border-red-200 bg-red-50/40 p-4 sm:p-6 dark:border-red-900/60 dark:bg-red-950/20">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-red-700 dark:text-red-400">
                    <Trash2 className="h-4 w-4" />
                    <h2 className="font-display text-base font-semibold">Delete Account</h2>
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    {profile.role === 'OWNER'
                      ? 'Permanently delete your owner account via email OTP verification. If you are the sole owner, your hostel listings will also be removed from public search.'
                      : 'Permanently delete your tenant portal login via email OTP verification. Hostel billing history stays safely archived with management.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDeleteOpen((v) => !v);
                    setDeleteFeedback(null);
                  }}
                  className="shrink-0 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 dark:border-red-800 dark:bg-slate-900 dark:text-red-300 dark:hover:bg-red-950/60"
                >
                  {deleteOpen ? 'Cancel' : 'Delete My Account'}
                </button>
              </div>

              {deleteOpen && (
                <div className="mt-4 space-y-4 border-t border-red-200/80 pt-4 dark:border-red-900/50">
                  {deleteFeedback && (
                    <div
                      role={deleteFeedback.kind === 'error' ? 'alert' : 'status'}
                      className={`rounded-lg border px-3 py-2 text-xs ${
                        deleteFeedback.kind === 'error'
                          ? 'border-red-300 bg-red-100/70 text-red-800 dark:border-red-800 dark:bg-red-950/60 dark:text-red-200'
                          : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                      }`}
                    >
                      {deleteFeedback.message}
                    </div>
                  )}

                  {deleteStep === 'IDLE' ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (deleteBusy) return;
                        setDeleteBusy(true);
                        setDeleteFeedback(null);
                        try {
                          const res = await apiFetch<{ message: string }>('/api/account/delete-account/request-otp', {
                            method: 'POST',
                            body: JSON.stringify({ currentPassword: deletePassword }),
                          });
                          setDeleteStep('OTP_SENT');
                          setDeleteFeedback({ kind: 'info', message: res.message });
                          showToast('Verification OTP sent to your email.');
                        } catch (err: any) {
                          const msg = err.message || 'Could not send deletion verification OTP';
                          setDeleteFeedback({ kind: 'error', message: msg });
                          showToast(msg, 'error');
                        } finally {
                          setDeleteBusy(false);
                        }
                      }}
                      className="space-y-3"
                    >
                      {profile.hasPassword && (
                        <div>
                          <label htmlFor="del-acct-pwd" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                            Confirm Current Password
                          </label>
                          <input
                            id="del-acct-pwd"
                            type="password"
                            required
                            value={deletePassword}
                            onChange={(e) => setDeletePassword(e.target.value)}
                            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          />
                        </div>
                      )}
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        We will send a 6-digit verification code to <strong className="font-mono">{profile.email}</strong>.
                      </p>
                      <button
                        type="submit"
                        disabled={deleteBusy}
                        className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60"
                      >
                        {deleteBusy ? 'Sending OTP...' : 'Send Deletion OTP to Email'}
                      </button>
                    </form>
                  ) : (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (deleteBusy) return;
                        setDeleteBusy(true);
                        setDeleteFeedback(null);
                        try {
                          const res = await apiFetch<{ message: string }>('/api/account/delete-account/confirm', {
                            method: 'POST',
                            body: JSON.stringify({
                              code: deleteOtp.trim(),
                              confirmPhrase: deleteConfirmPhrase.trim(),
                            }),
                          });
                          showToast(res.message || 'Account permanently deleted.');
                          window.location.assign('/');
                        } catch (err: any) {
                          const msg = err.message || 'Could not verify code and delete account';
                          setDeleteFeedback({ kind: 'error', message: msg });
                          showToast(msg, 'error');
                        } finally {
                          setDeleteBusy(false);
                        }
                      }}
                      className="space-y-3"
                    >
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <label htmlFor="del-acct-otp" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                            6-Digit Email OTP
                          </label>
                          <input
                            id="del-acct-otp"
                            required
                            maxLength={6}
                            value={deleteOtp}
                            onChange={(e) => setDeleteOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            placeholder="123456"
                            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm tracking-widest dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <label htmlFor="del-acct-confirm" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                            Type <span className="font-mono font-bold text-red-700 dark:text-red-400">DELETE</span> to confirm
                          </label>
                          <input
                            id="del-acct-confirm"
                            required
                            value={deleteConfirmPhrase}
                            onChange={(e) => setDeleteConfirmPhrase(e.target.value)}
                            placeholder="DELETE"
                            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="submit"
                          disabled={deleteBusy || deleteOtp.length !== 6 || deleteConfirmPhrase.trim().toUpperCase() !== 'DELETE'}
                          className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60"
                        >
                          {deleteBusy ? 'Deleting Account...' : 'Permanently Delete Account'}
                        </button>
                        <button
                          type="button"
                          disabled={deleteBusy}
                          onClick={() => {
                            setDeleteStep('IDLE');
                            setDeleteOtp('');
                            setDeleteConfirmPhrase('');
                          }}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          Start Over
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {section === 'notifications' && (
        <form
          onSubmit={handleSaveNotifs}
          className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="border-b border-slate-200 pb-4 dark:border-slate-800">
            <h2 className="font-display text-base font-semibold">Notification Preferences</h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Choose which hostel updates you want to receive. Account security alerts stay enabled for safety.
            </p>
          </div>

          <div className="mt-4 divide-y divide-slate-100 text-sm dark:divide-slate-800">
            <label className="flex cursor-pointer items-center justify-between gap-4 py-3.5">
              <div>
                <p className="font-medium text-slate-900 dark:text-white">Hostel Notices &amp; Announcements</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Important updates from hostel management.
                </p>
              </div>
              <input
                type="checkbox"
                checked={notifPrefs.hostelNotices}
                onChange={(e) => setNotifPrefs({ ...notifPrefs, hostelNotices: e.target.checked })}
                className="h-4 w-4 accent-teal-700"
              />
            </label>

            {data.profile.role === 'TENANT' && (
              <div className="border-t border-slate-200 py-4 dark:border-slate-800">
                <h3 className="font-medium text-slate-900 dark:text-white">Rent reminder delivery consent</h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Rent reminders are sent only through channels you explicitly enable. Turning a channel off opts you out immediately.
                </p>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                  WhatsApp and Email rent reminders are delivered only when you opt in and your hostel enables notifications. Reply STOP on WhatsApp at any time to opt out immediately.
                </p>
                <div className="mt-3 flex flex-wrap gap-6">
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={rentReminderConsent.email}
                      onChange={(e) => setRentReminderConsent({ ...rentReminderConsent, email: e.target.checked })}
                      className="h-4 w-4 accent-teal-700"
                    />
                    <span>Email</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={rentReminderConsent.whatsapp}
                      onChange={(e) => setRentReminderConsent({ ...rentReminderConsent, whatsapp: e.target.checked })}
                      className="h-4 w-4 accent-teal-700"
                    />
                    <span>WhatsApp</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleSaveRentReminderConsent()}
                    disabled={savingConsent}
                    className="rounded-lg bg-[#065F46] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                  >
                    {savingConsent ? 'Saving...' : 'Save channel consent'}
                  </button>
                </div>
              </div>
            )}

            <label className="flex cursor-pointer items-center justify-between gap-4 py-3.5">
              <div>
                <p className="font-medium text-slate-900 dark:text-white">Rent &amp; Payment Reminders</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Monthly invoice alerts and payment confirmation messages.
                </p>
              </div>
              <input
                type="checkbox"
                checked={notifPrefs.rentReminders}
                onChange={(e) => setNotifPrefs({ ...notifPrefs, rentReminders: e.target.checked })}
                className="h-4 w-4 accent-teal-700"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-4 py-3.5">
              <div>
                <p className="font-medium text-slate-900 dark:text-white">Complaint Status Updates</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Replies and resolution updates on maintenance tickets.
                </p>
              </div>
              <input
                type="checkbox"
                checked={notifPrefs.complaintUpdates}
                onChange={(e) => setNotifPrefs({ ...notifPrefs, complaintUpdates: e.target.checked })}
                className="h-4 w-4 accent-teal-700"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-4 py-3.5">
              <div>
                <p className="font-medium text-slate-900 dark:text-white">Seasonal accents &amp; wishes</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Show subtle festival header accents and bilingual wishes on festival days.
                </p>
              </div>
              <input
                type="checkbox"
                checked={seasonalAccentsEnabled}
                onChange={(e) => {
                  const next = e.target.checked;
                  setSeasonalAccentsEnabled(next);
                  setFestivalThemesEnabled(next);
                  showToast(next ? 'Seasonal accents enabled.' : 'Seasonal accents hidden.');
                }}
                className="h-4 w-4 accent-teal-700"
              />
            </label>

            <div className="flex items-center justify-between gap-4 py-3.5">
              <div>
                <p className="font-medium text-slate-900 dark:text-white">Essential Security Alerts</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Password resets, email changes, and sign-in alerts (always on).
                </p>
              </div>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-4 w-4" />
                <span>Always On</span>
              </span>
            </div>
          </div>

          <div className="mt-5 flex justify-end">
            <button
              type="submit"
              disabled={savingNotifs}
              className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
            >
              {savingNotifs ? 'Saving...' : 'Save Preferences'}
            </button>
          </div>
        </form>
      )}

      <ConfirmDialog
        open={confirmLogoutAllOpen}
        title="Log out from all devices?"
        description="This will immediately sign out every browser and phone — including your current session. You will need to sign in again."
        confirmLabel="Log out everywhere"
        destructive
        loading={loggingOutAll}
        onConfirm={() => void handleLogoutAllDevices()}
        onCancel={() => {
          if (!loggingOutAll) setConfirmLogoutAllOpen(false);
        }}
      />
    </div>
  );
}
