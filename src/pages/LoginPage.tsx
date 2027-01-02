import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { AlertCircle, ArrowLeft, ArrowRight, Eye, EyeOff, LogOut, Moon, Sun } from 'lucide-react';
import { LanguageSwitcher } from '../components/ui/LanguageSwitcher';
import { PgMantraaLogo } from '../components/brand/PgMantraaLogo';
import { FestivalAmbientLayer } from '../components/common/FestivalAmbientLayer';
import { FestivalWishBanner } from '../components/common/FestivalWishBanner';
import { SeoHead } from '../components/seo/SeoHead';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import {
  classifyAuthError,
  getDashboardRouteForRole,
  normalizeLoginIdentifier,
} from '../lib/authRoles';
import { formatTitleCase } from '../lib/format';
import {
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  verifyOtpSchema,
} from '../lib/validation';

type LoginFormValues = z.infer<typeof loginSchema>;
type ForgotFormValues = z.infer<typeof forgotPasswordSchema>;
type ResetFormValues = z.infer<typeof resetPasswordSchema>;
type VerifyOtpFormValues = z.infer<typeof verifyOtpSchema>;
type LoginPageMode = 'login' | 'forgot' | 'reset' | 'otp';

function resolveInitialMode(param: string | null): LoginPageMode {
  if (param === 'forgot') return 'forgot';
  if (param === 'reset') return 'reset';
  if (param === 'otp') return 'otp';
  return 'login';
}

export function LoginPage() {
  const {
    user,
    darkMode,
    toggleDarkMode,
    googleAuthEnabled,
    authPolicy,
    loginWithCredentials,
    requestAccountOtp,
    verifyTenantOtp,
    forgotPassword,
    resetPassword,
    loginWithGoogle,
    logout,
  } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialModeParam = searchParams.get('mode');
  const [mode, setMode] = useState<LoginPageMode>(resolveInitialMode(initialModeParam));
  const [googleBusy, setGoogleBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [otpSendBusy, setOtpSendBusy] = useState(false);
  const [otpCooldownSeconds, setOtpCooldownSeconds] = useState(0);
  const [resetSendBusy, setResetSendBusy] = useState(false);
  const [resetCooldownSeconds, setResetCooldownSeconds] = useState(0);
  const loginInFlightRef = useRef(false);

  // Password visibility toggles
  const [showLoginPwd, setShowLoginPwd] = useState(false);
  const [showResetPwd, setShowResetPwd] = useState(false);

  useEffect(() => {
    const m = searchParams.get('mode');
    if (m === 'login' || m === 'register') {
      setMode('login');
    } else if (m === 'forgot' || m === 'reset' || m === 'otp') {
      setMode(m);
    }
    setAuthError(null);
    setInfoMessage(null);
  }, [searchParams]);

  useEffect(() => {
    if (otpCooldownSeconds <= 0 && resetCooldownSeconds <= 0) return;
    const timer = globalThis.setInterval(() => {
      setOtpCooldownSeconds((prev) => (prev > 0 ? prev - 1 : 0));
      setResetCooldownSeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => globalThis.clearInterval(timer);
  }, [otpCooldownSeconds > 0, resetCooldownSeconds > 0]);

  const loginForm = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { identifier: '', password: '' },
  });

  const forgotForm = useForm<ForgotFormValues>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { identifier: '' },
  });

  const resetForm = useForm<ResetFormValues>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { identifier: '', code: '', newPassword: '' },
  });

  const otpForm = useForm<VerifyOtpFormValues>({
    resolver: zodResolver(verifyOtpSchema),
    defaultValues: { email: '', otp: '' },
  });

  const routeAfterLogin = (role: string) => {
    navigate(getDashboardRouteForRole(role), { replace: true });
  };

  const switchMode = (nextMode: LoginPageMode) => {
    setAuthError(null);
    setInfoMessage(null);
    setMode(nextMode);
  };

  const onLoginSubmit = async (values: LoginFormValues) => {
    if (loginInFlightRef.current) return;
    loginInFlightRef.current = true;
    setAuthError(null);
    setInfoMessage(null);
    const { identifier, normalizedPhone } = normalizeLoginIdentifier(values.identifier);
    const normalizedIdentifier = normalizedPhone || identifier;
    try {
      const u = await loginWithCredentials(normalizedIdentifier, values.password);
      showToast(`Welcome back, ${formatTitleCase(u.name)}`);
      routeAfterLogin(u.role);
    } catch (err: unknown) {
      const classified = classifyAuthError(err, 'Sign in failed');
      if (
        classified.requiresVerification &&
        (authPolicy.emailVerificationEnabled || (authPolicy.smsOtpEnabled && classified.code !== 'EMAIL_NOT_VERIFIED'))
      ) {
        const anyErr = err as { data?: { email?: string } } | null;
        const targetEmail = anyErr?.data?.email || normalizedIdentifier;
        otpForm.setValue('email', targetEmail);
        setMode('otp');
        setInfoMessage(classified.message);
        showToast(classified.message, 'info');
        if (authPolicy.emailVerificationEnabled && requestAccountOtp && targetEmail.includes('@')) {
          setOtpSendBusy(true);
          void requestAccountOtp(targetEmail)
            .then((res) => {
              setInfoMessage(res.message);
              setOtpCooldownSeconds(30);
            })
            .catch((otpErr: unknown) => {
              const otpClassified = classifyAuthError(otpErr, 'Could not send verification code');
              setAuthError(otpClassified.message);
              showToast(otpClassified.message, 'error');
            })
            .finally(() => {
              setOtpSendBusy(false);
            });
        }
      } else {
        const message =
          classified.code === 'INVALID_CREDENTIALS'
            ? 'Incorrect mobile number, email, or password. Please try again or tap "Forgot password?".'
            : classified.message;
        setAuthError(message);
        showToast(message, 'error');
      }
    } finally {
      loginInFlightRef.current = false;
    }
  };

  const onForgotSubmit = async (values: ForgotFormValues) => {
    setAuthError(null);
    setInfoMessage(null);
    try {
      const identifier = values.identifier.trim();
      const result = await forgotPassword(identifier);
      resetForm.setValue('identifier', identifier);
      setInfoMessage(result.message);
      setResetCooldownSeconds(30);
      setMode('reset');
      showToast(result.message);
    } catch (err: unknown) {
      const classified = classifyAuthError(err, 'Could not request password reset');
      setAuthError(classified.message);
      showToast(classified.message, 'error');
    }
  };

  const handleResendResetCode = async () => {
    if (resetSendBusy || resetCooldownSeconds > 0) return;
    const valid = await resetForm.trigger('identifier');
    if (!valid) return;
    const identifier = resetForm.getValues('identifier').trim();
    if (!identifier) return;
    setAuthError(null);
    setInfoMessage(null);
    setResetSendBusy(true);
    try {
      const result = await forgotPassword(identifier);
      setInfoMessage(result.message);
      setResetCooldownSeconds(30);
      showToast(result.message);
    } catch (err: unknown) {
      const classified = classifyAuthError(err, 'Could not resend password reset code');
      setAuthError(classified.message);
      showToast(classified.message, 'error');
    } finally {
      setResetSendBusy(false);
    }
  };

  const onResetSubmit = async (values: ResetFormValues) => {
    setAuthError(null);
    setInfoMessage(null);
    try {
      const result = await resetPassword({
        identifier: values.identifier.trim(),
        code: values.code.trim(),
        newPassword: values.newPassword,
      });
      resetForm.reset();
      setMode('login');
      setInfoMessage(result.message);
      showToast(result.message);
    } catch (err: unknown) {
      const classified = classifyAuthError(err, 'Could not reset password');
      setAuthError(classified.message);
      showToast(classified.message, 'error');
    }
  };

  const onOtpSubmit = async (values: VerifyOtpFormValues) => {
    setAuthError(null);
    setInfoMessage(null);
    try {
      const u = await verifyTenantOtp(values.email.trim(), values.otp.trim());
      showToast(`Welcome, ${u.name}`);
      routeAfterLogin(u.role);
    } catch (err: unknown) {
      const classified = classifyAuthError(err, 'OTP verification failed');
      setAuthError(classified.message);
      showToast(classified.message, 'error');
    }
  };

  const handleRequestAccountOtp = async () => {
    if (!requestAccountOtp || otpSendBusy || otpCooldownSeconds > 0) return;
    const valid = await otpForm.trigger('email');
    if (!valid) return;
    setAuthError(null);
    setInfoMessage(null);
    setOtpSendBusy(true);
    try {
      const res = await requestAccountOtp(otpForm.getValues('email').trim());
      setInfoMessage(res.message);
      setOtpCooldownSeconds(30);
      showToast(res.message);
    } catch (err: unknown) {
      const classified = classifyAuthError(err, 'Could not send verification code');
      setAuthError(classified.message);
      showToast(classified.message, 'error');
    } finally {
      setOtpSendBusy(false);
    }
  };

  const handleGoogle = async () => {
    if (googleBusy) return;
    setGoogleBusy(true);
    setAuthError(null);
    try {
      const u = await loginWithGoogle();
      if (u) {
        showToast(`Signed in with Google as ${u.name}`);
        routeAfterLogin(u.role);
      } else {
        const msg = 'Login successful, but your account profile could not be loaded. Please contact support.';
        setAuthError(msg);
        showToast(msg, 'error');
      }
    } catch (err: unknown) {
      const classified = classifyAuthError(err, 'Google Sign-In failed');
      setAuthError(classified.message);
      showToast(classified.message, 'error');
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleLogout = async () => {
    setAuthError(null);
    await logout();
    showToast('Logged out successfully');
  };

  const inputClass =
    'mt-1 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 dark:border-slate-700 dark:bg-[#09121B] dark:text-slate-100 dark:placeholder:text-slate-400 dark:focus:border-emerald-500 dark:focus:ring-emerald-500/20';

  return (
    <div className="pg-canvas-grid relative flex min-h-screen flex-col justify-center overflow-x-clip px-4 py-12">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-36 overflow-hidden">
        <FestivalAmbientLayer />
      </div>
      <SeoHead
        title="Sign In | PGMantra"
        description="Sign in to your PGMantra owner, manager, or student resident account."
        canonicalPath="/login"
        robots="noindex,nofollow"
      />
      <div className="mx-auto w-full max-w-md">
        <div className="flex items-center justify-between gap-2">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to PGMantra Home</span>
          </Link>
          <div className="flex items-center gap-2">
            <LanguageSwitcher compact variant="segmented" />
            <button
              type="button"
              onClick={toggleDarkMode}
              aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200/90 bg-white/90 text-slate-600 transition-colors hover:border-emerald-500/40 hover:text-[#065F46] dark:border-white/10 dark:bg-[#0B1220] dark:text-slate-300 dark:hover:text-emerald-400"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {user && (
          <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-3 text-xs dark:border-emerald-400/25 dark:bg-emerald-500/10">
            <div className="min-w-0">
              <p className="font-semibold text-slate-900 dark:text-white">
                Signed in as {user.name}
              </p>
              <p className="truncate text-[#065F46] dark:text-emerald-400">
                {user.role} · {user.email || (user.phone ? `+91 ${user.phone}` : '')}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => routeAfterLogin(user.role)}
                className="pg-btn-primary px-3 py-1.5 font-semibold"
              >
                Open
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="pg-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 font-medium"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Log Out</span>
              </button>
            </div>
          </div>
        )}

        <div className="relative z-10 pg-card-static mt-4 p-7 sm:p-8">
          <div className="mb-3 flex flex-col items-center gap-2.5">
            <PgMantraaLogo shape="circle" size="xl" />
            <FestivalWishBanner variant="subtle" />
          </div>
          {authError && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
              <span>{authError}</span>
            </div>
          )}

          {infoMessage && (
            <div
              role="status"
              className="mb-4 rounded-lg border border-teal-200 bg-teal-50 px-3.5 py-2.5 text-xs font-medium text-teal-900 dark:border-teal-900/60 dark:bg-teal-950/40 dark:text-teal-200"
            >
              {infoMessage}
            </div>
          )}

          {mode === 'login' && (
            <>
              <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Sign in to PGMantra
              </h1>
              <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
                Enter your mobile number or email to manage your hostel.
              </p>

              <form onSubmit={loginForm.handleSubmit(onLoginSubmit)} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="login-identifier" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Email or Mobile Number
                  </label>
                  <input
                    id="login-identifier"
                    type="text"
                    autoComplete="username"
                    placeholder="name@company.com or +91 98765 43210"
                    {...loginForm.register('identifier')}
                    className={inputClass}
                  />
                  {loginForm.formState.errors.identifier && (
                    <p className="mt-1 text-xs text-red-600">{loginForm.formState.errors.identifier.message}</p>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <label htmlFor="login-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => switchMode('forgot')}
                      className="text-xs font-medium text-emerald-700 hover:text-emerald-800 hover:underline dark:text-emerald-400 dark:hover:text-emerald-300"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      id="login-password"
                      type={showLoginPwd ? 'text' : 'password'}
                      placeholder="Enter password"
                      {...loginForm.register('password')}
                      className={`${inputClass} pr-10`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowLoginPwd((v) => !v)}
                      aria-label={showLoginPwd ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    >
                      {showLoginPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  {loginForm.formState.errors.password && (
                    <p className="mt-1 text-xs text-red-600">{loginForm.formState.errors.password.message}</p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={loginForm.formState.isSubmitting}
                  className="pg-btn-primary min-h-[44px] w-full px-4 py-2.5 text-sm"
                >
                  {loginForm.formState.isSubmitting ? 'Signing in...' : 'Sign In'}
                </button>
              </form>
            </>
          )}

          {mode === 'forgot' && (
            <div className="space-y-4">
              <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                Forgot Password
              </h1>
              {!authPolicy.passwordResetEmailEnabled ? (
                <>
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                    {authPolicy.forgotPasswordMessage}
                  </div>
                  {googleAuthEnabled && (
                    <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                      Signed up with Google? Go back, click <strong>Continue with Google</strong>, and create or update your
                      password anytime under <strong>Account &amp; Security</strong>.
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-800"
                  >
                    Back to Sign In
                  </button>
                </>
              ) : (
                <>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    Enter your registered email or mobile number and we will send a 6-digit reset code.
                  </p>
                  <form onSubmit={forgotForm.handleSubmit(onForgotSubmit)} className="space-y-4">
                    <div>
                      <label htmlFor="forgot-identifier" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Email or Mobile Number
                      </label>
                      <input
                        id="forgot-identifier"
                        type="text"
                        placeholder="name@company.com or +91 98765 43210"
                        {...forgotForm.register('identifier')}
                        className={inputClass}
                      />
                      {forgotForm.formState.errors.identifier && (
                        <p className="mt-1 text-xs text-red-600">{forgotForm.formState.errors.identifier.message}</p>
                      )}
                    </div>
                    <button
                      type="submit"
                      disabled={forgotForm.formState.isSubmitting}
                      className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
                    >
                      {forgotForm.formState.isSubmitting ? 'Sending code...' : 'Send Reset Code'}
                    </button>
                  </form>
                  <div className="flex items-center justify-between text-xs">
                    <button
                      type="button"
                      onClick={() => switchMode('reset')}
                      className="font-medium text-teal-700 hover:underline dark:text-teal-400"
                    >
                      Already have a reset code?
                    </button>
                    <button
                      type="button"
                      onClick={() => switchMode('login')}
                      className="font-medium text-slate-600 hover:underline dark:text-slate-400"
                    >
                      Back to Sign In
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {mode === 'reset' && (
            <div className="space-y-4">
              <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                Reset Password
              </h1>
              {!authPolicy.passwordResetEmailEnabled ? (
                <>
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                    {authPolicy.forgotPasswordMessage}
                  </div>
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-800"
                  >
                    Back to Sign In
                  </button>
                </>
              ) : (
                <>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    Enter the 6-digit code sent to your email along with your new password.
                  </p>
                  <form onSubmit={resetForm.handleSubmit(onResetSubmit)} className="space-y-4">
                    <div>
                      <label htmlFor="reset-identifier" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Email or Mobile Number
                      </label>
                      <input
                        id="reset-identifier"
                        type="text"
                        placeholder="name@company.com"
                        {...resetForm.register('identifier')}
                        className={inputClass}
                      />
                      {resetForm.formState.errors.identifier && (
                        <p className="mt-1 text-xs text-red-600">{resetForm.formState.errors.identifier.message}</p>
                      )}
                    </div>
                    <div>
                      <label htmlFor="reset-code" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        6-Digit Reset Code
                      </label>
                      <input
                        id="reset-code"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        placeholder="123456"
                        {...resetForm.register('code')}
                        className={inputClass}
                      />
                      {resetForm.formState.errors.code && (
                        <p className="mt-1 text-xs text-red-600">{resetForm.formState.errors.code.message}</p>
                      )}
                    </div>
                    <div>
                      <label htmlFor="reset-new-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        New Password
                      </label>
                      <div className="relative">
                        <input
                          id="reset-new-password"
                          type={showResetPwd ? 'text' : 'password'}
                          placeholder="At least 12 characters"
                          {...resetForm.register('newPassword')}
                          className={`${inputClass} pr-10`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowResetPwd((v) => !v)}
                          aria-label={showResetPwd ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                        >
                          {showResetPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                      {resetForm.formState.errors.newPassword && (
                        <p className="mt-1 text-xs text-red-600">{resetForm.formState.errors.newPassword.message}</p>
                      )}
                    </div>
                    <button
                      type="submit"
                      disabled={resetForm.formState.isSubmitting}
                      className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
                    >
                      {resetForm.formState.isSubmitting ? 'Updating password...' : 'Update Password'}
                    </button>
                    <button
                      type="button"
                      disabled={resetSendBusy || resetCooldownSeconds > 0}
                      onClick={() => void handleResendResetCode()}
                      className="w-full rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-teal-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-teal-400 dark:hover:bg-slate-800"
                    >
                      {resetSendBusy
                        ? 'Sending reset code...'
                        : resetCooldownSeconds > 0
                          ? `Resend Reset Code (${resetCooldownSeconds}s)`
                          : 'Resend Reset Code'}
                    </button>
                  </form>
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="w-full rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    Back to Sign In
                  </button>
                </>
              )}
            </div>
          )}

          {mode === 'otp' && (
            <div className="space-y-4">
              <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                Verify Account Code
              </h1>
              {!authPolicy.emailVerificationEnabled && !authPolicy.smsOtpEnabled ? (
                <>
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                    OTP verification is disabled during testing.
                  </div>
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-800"
                  >
                    Back to Sign In
                  </button>
                </>
              ) : (
                <>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    Enter your email address and the 6-digit verification code to activate your session.
                  </p>
                  <form onSubmit={otpForm.handleSubmit(onOtpSubmit)} className="space-y-4">
                    <div>
                      <label htmlFor="otp-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Email Address
                      </label>
                      <input
                        id="otp-email"
                        type="email"
                        placeholder="name@company.com"
                        {...otpForm.register('email')}
                        className={inputClass}
                      />
                      {otpForm.formState.errors.email && (
                        <p className="mt-1 text-xs text-red-600">{otpForm.formState.errors.email.message}</p>
                      )}
                    </div>
                    <div>
                      <label htmlFor="otp-code" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        6-Digit Verification Code
                      </label>
                      <input
                        id="otp-code"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        placeholder="123456"
                        {...otpForm.register('otp')}
                        className={inputClass}
                      />
                      {otpForm.formState.errors.otp && (
                        <p className="mt-1 text-xs text-red-600">{otpForm.formState.errors.otp.message}</p>
                      )}
                    </div>
                    <button
                      type="submit"
                      disabled={otpForm.formState.isSubmitting}
                      className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
                    >
                      {otpForm.formState.isSubmitting ? 'Verifying...' : 'Verify & Sign In'}
                    </button>
                    {authPolicy.emailVerificationEnabled && requestAccountOtp && (
                      <button
                        type="button"
                        disabled={otpSendBusy || otpCooldownSeconds > 0}
                        onClick={handleRequestAccountOtp}
                        className="w-full rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-teal-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-teal-400 dark:hover:bg-slate-800"
                      >
                        {otpSendBusy
                          ? 'Sending verification code...'
                          : otpCooldownSeconds > 0
                            ? `Resend Verification Code (${otpCooldownSeconds}s)`
                            : 'Send / Resend Email Verification Code'}
                      </button>
                    )}
                  </form>
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="w-full rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    Back to Sign In
                  </button>
                </>
              )}
            </div>
          )}

          {mode === 'login' && googleAuthEnabled && (
            <>
              <div className="my-5 flex items-center gap-3">
                <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                <span className="text-xs text-slate-400">or</span>
                <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
              </div>

              <button
                type="button"
                onClick={handleGoogle}
                disabled={googleBusy}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:bg-slate-800"
              >
                <svg aria-hidden="true" className="h-5 w-5" viewBox="0 0 48 48">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.91 2.38 30.47 0 24 0 14.62 0 6.51 5.38 3.44 13.22l7.98 6.19C13.34 13.72 18.21 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.27 5.48-4.78 7.18l7.73 6C44.4 37.97 46.98 31.7 46.98 24.55z" />
                  <path fill="#FBBC05" d="M11.42 28.59A14.4 14.4 0 0 1 10.65 24c0-1.59.28-3.12.77-4.59l-7.98-6.19A23.9 23.9 0 0 0 0 24c0 3.87.93 7.53 2.58 10.78l8.84-6.19z" />
                  <path fill="#34A853" d="M24 48c6.47 0 11.91-2.13 15.89-5.8l-7.73-6c-2.14 1.44-4.88 2.3-8.16 2.3-5.79 0-10.66-4.22-12.58-9.91l-8.84 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
                <span>{googleBusy ? 'Connecting Google...' : 'Continue with Google'}</span>
              </button>
            </>
          )}
          {mode === 'login' && (
            <p className="mt-5 text-center text-sm text-slate-600 dark:text-slate-300">
              New to PGMantra?{' '}
              <Link
                to="/#demo"
                className="inline-flex items-center gap-1 font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
              >
                <span>Request account / list hostel</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
