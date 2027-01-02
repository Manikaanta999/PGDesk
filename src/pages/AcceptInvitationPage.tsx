import { FormEvent, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowLeft, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { SeoHead } from '../components/seo/SeoHead';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { apiFetch } from '../lib/api';
import { getDashboardRouteForRole } from '../lib/authRoles';
import { formatDateTimeIST } from '../lib/format';
import { PASSWORD_MIN_LENGTH, validateNewPassword } from '../lib/passwordPolicy';

type InvitationPreview =
  | {
      valid: true;
      status: 'PENDING';
      role: 'OWNER' | 'MANAGER' | 'TENANT';
      name: string;
      email: string | null;
      phone?: string | null;
      deliveryChannel?: 'WHATSAPP' | 'EMAIL' | 'BOTH' | 'LINK_ONLY';
      organizationName: string;
      expiresAt: string;
    }
  | {
      valid: false;
      status: 'INVALID' | 'EXPIRED' | 'REVOKED' | 'ACCEPTED';
      error: string;
    };

function extractInvitationToken(search: string, hash: string): string {
  const fromQuery = new URLSearchParams(search).get('token')?.trim();
  if (fromQuery) return fromQuery;
  const fromHash = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash).get('token')?.trim();
  return fromHash || '';
}

export function AcceptInvitationPage({
  initialPreview = null,
}: {
  initialPreview?: InvitationPreview | null;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { acceptInvitation, acceptInvitationWithGoogle, googleAuthEnabled } = useAuth();
  const { showToast } = useToast();
  const [token, setToken] = useState(() => extractInvitationToken(location.search, location.hash));
  const [preview, setPreview] = useState<InvitationPreview | null>(initialPreview);
  const [validating, setValidating] = useState(Boolean(token) && initialPreview === null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [optionalEmail, setOptionalEmail] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);

  useEffect(() => {
    const incoming = extractInvitationToken(location.search, location.hash);
    if (incoming && incoming !== token) {
      setToken(incoming);
    }
    if ((incoming || token) && typeof window !== 'undefined' && (window.location.search || window.location.hash)) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [location.search, location.hash, token]);

  useEffect(() => {
    if (initialPreview !== null) return;
    if (!token) {
      setPreview(null);
      setValidating(false);
      return;
    }
    let active = true;
    setValidating(true);
    void apiFetch<InvitationPreview>('/api/invitations/validate', {
      method: 'POST',
      body: JSON.stringify({ token }),
    })
      .then((result) => {
        if (active) setPreview(result);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const message = err instanceof Error ? err.message : 'This invitation link is invalid or expired.';
        setPreview({ valid: false, status: 'INVALID', error: message });
      })
      .finally(() => {
        if (active) setValidating(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const passwordCheck = validateNewPassword(password, undefined, 'Password');
    if (!passwordCheck.valid) {
      setError(passwordCheck.message || `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const user = await acceptInvitation(
        token,
        password,
        optionalEmail.trim() || undefined
      );
      showToast(`Welcome to PGMantra, ${user.name}`);
      navigate(getDashboardRouteForRole(user.role), { replace: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invitation is invalid or expired.';
      setError(message);
      showToast(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAcceptWithGoogle = async () => {
    if (!acceptInvitationWithGoogle || googleBusy || submitting) return;
    setError(null);
    setGoogleBusy(true);
    try {
      const user = await acceptInvitationWithGoogle(token);
      showToast(`Welcome to PGMantra, ${user.name}`);
      navigate(getDashboardRouteForRole(user.role), { replace: true });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      const isConflictOrExpired =
        /expired|invalid|already|conflict|used/i.test(rawMsg);
      const message = isConflictOrExpired
        ? rawMsg
        : 'Something wrong with Google Sign-In. Try creating a password above instead.';
      setError(message);
      showToast(message, 'error');
    } finally {
      setGoogleBusy(false);
    }
  };

  return (
    <div className="pg-canvas-grid flex min-h-screen flex-col justify-center px-4 py-12">
      <SeoHead
        title="Accept Invitation | PGMantra"
        description="Activate your PGMantra hostel owner, manager, or resident account."
        canonicalPath="/accept-invitation"
        robots="noindex,nofollow"
      />
      <div className="mx-auto w-full max-w-md">
        <Link
          to="/login"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to sign in
        </Link>
        <div className="pg-card-static mt-4 p-7">
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Accept your invitation
          </h1>
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
            Set a password to activate the account attached to this single-use invitation.
          </p>
          {!token ? (
            <p className="mt-5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
              This invitation link is invalid or incomplete.
            </p>
          ) : validating ? (
            <p className="mt-5 text-sm text-slate-500 dark:text-slate-400">Checking invitation link...</p>
          ) : preview && !preview.valid ? (
            <div className="mt-5 space-y-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
              <p className="font-semibold">{preview.error}</p>
              <p className="text-xs opacity-90">
                Status: {preview.status}. Ask your hostel administrator or PGMantra team to issue a fresh invitation.
              </p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              {preview && preview.valid && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 text-xs text-slate-900 dark:border-emerald-400/25 dark:bg-emerald-500/10 dark:text-slate-100">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <CheckCircle2 className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
                    <span>{preview.organizationName} · {preview.role === 'TENANT' ? 'Resident Portal' : preview.role === 'MANAGER' ? 'Manager Access' : 'Owner Account'}</span>
                  </div>
                  <p className="mt-1">
                    {preview.name} ({[preview.phone ? `+91 ${preview.phone}` : null, preview.email].filter(Boolean).join(' · ')})
                  </p>
                  <p className="mt-0.5 text-[11px] opacity-80">Expires: {formatDateTimeIST(preview.expiresAt)}</p>
                </div>
              )}
              {error && (
                <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
              {googleAuthEnabled && acceptInvitationWithGoogle && (
                <>
                  <button
                    type="button"
                    disabled={googleBusy || submitting}
                    onClick={() => void handleAcceptWithGoogle()}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:bg-slate-800"
                  >
                    <svg aria-hidden="true" className="h-5 w-5" viewBox="0 0 48 48">
                      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.91 2.38 30.47 0 24 0 14.62 0 6.51 5.38 3.44 13.22l7.98 6.19C13.34 13.72 18.21 9.5 24 9.5z" />
                      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.27 5.48-4.78 7.18l7.73 6C44.4 37.97 46.98 31.7 46.98 24.55z" />
                      <path fill="#FBBC05" d="M11.42 28.59A14.4 14.4 0 0 1 10.65 24c0-1.59.28-3.12.77-4.59l-7.98-6.19A23.9 23.9 0 0 0 0 24c0 3.87.93 7.53 2.58 10.78l8.84-6.19z" />
                      <path fill="#34A853" d="M24 48c6.47 0 11.91-2.13 15.89-5.8l-7.73-6c-2.14 1.44-4.88 2.3-8.16 2.3-5.79 0-10.66-4.22-12.58-9.91l-8.84 6.19C6.51 42.62 14.62 48 24 48z" />
                    </svg>
                    <span>{googleBusy ? 'Connecting Google...' : 'Continue with Google'}</span>
                  </button>
                  <div className="flex items-center gap-3">
                    <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                    <span className="text-xs text-slate-400">or set a password</span>
                    <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                  </div>
                </>
              )}
              {preview && preview.valid && !preview.email && (
                <div>
                  <label htmlFor="invitation-optional-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Email Address (Optional — for password reset &amp; Google login)
                  </label>
                  <input
                    id="invitation-optional-email"
                    type="email"
                    autoComplete="email"
                    placeholder="name@example.com"
                    value={optionalEmail}
                    onChange={(event) => setOptionalEmail(event.target.value)}
                    className="pg-input mt-1 min-h-[44px] w-full text-sm"
                  />
                </div>
              )}
              <div>
                <label htmlFor="invitation-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Password (minimum 12 characters)
                </label>
                <div className="relative mt-1">
                  <input
                    id="invitation-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    minLength={12}
                    maxLength={100}
                    required
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    className="pg-input min-h-[44px] w-full pr-11 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/10"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <div>
                <label htmlFor="invitation-confirm-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Confirm password
                </label>
                <div className="relative mt-1">
                  <input
                    id="invitation-confirm-password"
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    minLength={12}
                    maxLength={100}
                    required
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    className="pg-input min-h-[44px] w-full pr-11 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-1 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/10"
                  >
                    {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="pg-btn-primary min-h-[44px] w-full px-4 py-2.5 text-sm"
              >
                {submitting ? 'Activating account...' : 'Accept invitation'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
