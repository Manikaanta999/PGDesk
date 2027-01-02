import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  Phone,
  Search,
} from 'lucide-react';
import { signInWithPopup } from 'firebase/auth';
import { PgMantraaLogo } from '../components/brand/PgMantraaLogo';
import { SeoHead } from '../components/seo/SeoHead';
import { apiFetch } from '../lib/api';
import { formatShortOrdinalFloor } from '../lib/bedMapCopy';
import { auth, googleAuthProvider, isFirebaseConfigured } from '../lib/firebase';
import { formatDateIN, formatTitleCase } from '../lib/format';
import { PASSWORD_MIN_LENGTH, validateNewPassword } from '../lib/passwordPolicy';

interface RentableRoomOption {
  id: number;
  roomNumber: string;
  floorNumber: number;
  roomType: string;
  isAc: boolean;
}

interface VerifiedHostelPayload {
  propertyId: number;
  propertyName: string;
  city: string;
  locality: string;
  googleAuthEnabled: boolean;
  ownerContact: { name: string; phone: string };
  rooms: RentableRoomOption[];
}

interface RegistrationStatusPayload {
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'NOT_FOUND';
  rejectionReason?: string | null;
  message?: string;
  ownerContact?: { name: string; phone: string };
  registration?: {
    id: number;
    name: string;
    phone: string;
    email: string | null;
    collegeOrWorkplace: string;
    roomId: number | null;
    roomNumber: string | null;
    bedLabel: string | null;
    joiningMonth: string | null;
    loginType: 'GOOGLE' | 'PASSWORD';
    createdAt: string;
    reviewedAt: string | null;
  };
}

export function PublicJoinPage() {
  const { slug = '' } = useParams<{ slug: string }>();

  const [metaLoading, setMetaLoading] = useState(true);
  const [meta, setMeta] = useState<{
    propertyName: string;
    city: string;
    locality: string;
    selfRegistrationEnabled: boolean;
  } | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);

  const [joinCode, setJoinCode] = useState('');
  const [verifyingCode, setVerifyingCode] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifiedHostel, setVerifiedHostel] = useState<VerifiedHostelPayload | null>(null);

  // Student form fields
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [collegeOrWorkplace, setCollegeOrWorkplace] = useState('');
  const [roomId, setRoomId] = useState<number>(0);
  const [joiningMonth, setJoiningMonth] = useState('');
  const [email, setEmail] = useState('');

  const [loginMode, setLoginMode] = useState<'PASSWORD' | 'GOOGLE'>('PASSWORD');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [firebaseIdToken, setFirebaseIdToken] = useState('');
  const [googleEmail, setGoogleEmail] = useState('');
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleErrorMsg, setGoogleErrorMsg] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const [selectedFloor, setSelectedFloor] = useState<number | 'ALL'>('ALL');
  const [roomSearch, setRoomSearch] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [resubmitMode, setResubmitMode] = useState(false);

  const [statusCard, setStatusCard] = useState<RegistrationStatusPayload | null>(null);
  const [statusCheckOpen, setStatusCheckOpen] = useState(false);
  const [statusPhone, setStatusPhone] = useState('');
  const [checkingStatus, setCheckingStatus] = useState(false);

  useEffect(() => {
    if (!slug) {
      setMetaLoading(false);
      setMetaError('Invalid hostel registration link.');
      return;
    }
    let active = true;
    setMetaLoading(true);
    setMetaError(null);
    void apiFetch<{
      propertyName: string;
      city: string;
      locality: string;
      selfRegistrationEnabled: boolean;
    }>(`/api/public/join/${encodeURIComponent(slug)}/meta`)
      .then((res) => {
        if (active) setMeta(res);
      })
      .catch((err: unknown) => {
        if (active) {
          setMetaError(err instanceof Error ? err.message : 'Hostel link not found.');
        }
      })
      .finally(() => {
        if (active) setMetaLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slug]);

  const handleVerifyCode = async (e: FormEvent) => {
    e.preventDefault();
    const cleanCode = joinCode.replace(/\D/g, '').slice(0, 4);
    if (cleanCode.length !== 4) {
      setVerifyError('Enter the 4-digit Hostel Join Code shared by your owner.');
      return;
    }
    setVerifyingCode(true);
    setVerifyError(null);
    try {
      const res = await apiFetch<VerifiedHostelPayload>(
        `/api/public/join/${encodeURIComponent(slug)}/verify`,
        {
          method: 'POST',
          body: JSON.stringify({ joinCode: cleanCode }),
        }
      );
      setJoinCode(cleanCode);
      setVerifiedHostel(res);
      if (res.rooms.length > 0) {
        setRoomId(res.rooms[0].id);
      }
    } catch (err: unknown) {
      setVerifyError(err instanceof Error ? err.message : 'Invalid join code.');
    } finally {
      setVerifyingCode(false);
    }
  };

  const handleGoogleConnect = async () => {
    if (!isFirebaseConfigured || !auth || !googleAuthProvider || googleBusy) return;
    setGoogleBusy(true);
    setSubmitError(null);
    setGoogleErrorMsg(null);
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      const token = await cred.user.getIdToken();
      const linkedMail = cred.user.email?.trim().toLowerCase() || '';
      setFirebaseIdToken(token);
      setGoogleEmail(linkedMail);
      if (!email && linkedMail) setEmail(linkedMail);
      if (!name && cred.user.displayName) setName(cred.user.displayName);
      setLoginMode('GOOGLE');
    } catch {
      setFirebaseIdToken('');
      setGoogleEmail('');
      setLoginMode('PASSWORD');
      setGoogleErrorMsg('Something wrong with Google Sign-In. Please try Password instead.');
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleCheckStatus = async (useGoogle = false) => {
    if (!verifiedHostel || checkingStatus) return;
    setCheckingStatus(true);
    setSubmitError(null);
    try {
      let idTokenToUse = '';
      if (useGoogle) {
        if (!isFirebaseConfigured || !auth || !googleAuthProvider) {
          setSubmitError('Something wrong with Google Sign-In. Try checking with your mobile number instead.');
          setCheckingStatus(false);
          return;
        }
        const cred = await signInWithPopup(auth, googleAuthProvider);
        idTokenToUse = await cred.user.getIdToken();
      }
      const res = await apiFetch<RegistrationStatusPayload>(
        `/api/public/join/${encodeURIComponent(slug)}/status`,
        {
          method: 'POST',
          body: JSON.stringify({
            joinCode,
            ...(idTokenToUse ? { firebaseIdToken: idTokenToUse } : { phone: statusPhone }),
          }),
        }
      );
      setStatusCard(res);
    } catch (err: unknown) {
      setSubmitError(
        useGoogle
          ? 'Something wrong with Google Sign-In. Try checking with your mobile number instead.'
          : err instanceof Error
            ? err.message
            : 'Could not check status.'
      );
    } finally {
      setCheckingStatus(false);
    }
  };

  const roomFloors = useMemo(() => {
    const rooms = verifiedHostel?.rooms ?? [];
    const counts = new Map<number, number>();
    for (const r of rooms) {
      counts.set(r.floorNumber, (counts.get(r.floorNumber) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort(([a], [b]) => a - b)
      .map(([floorNumber, count]) => ({ floorNumber, count }));
  }, [verifiedHostel?.rooms]);

  const visibleHostelRooms = useMemo(() => {
    const rooms = verifiedHostel?.rooms ?? [];
    const q = roomSearch.trim().toLowerCase();
    return rooms.filter((r) => {
      if (q) {
        return r.roomNumber.toLowerCase().includes(q) || `room ${r.roomNumber}`.toLowerCase().includes(q);
      }
      return selectedFloor === 'ALL' || r.floorNumber === selectedFloor;
    });
  }, [verifiedHostel?.rooms, roomSearch, selectedFloor]);

  const handleSubmitRegistration = async (e: FormEvent) => {
    e.preventDefault();
    if (!verifiedHostel || submitting || submitLockRef.current) return;
    setSubmitError(null);

    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10) {
      setSubmitError('Enter your 10-digit mobile number.');
      return;
    }
    if (!roomId) {
      setSubmitError('Select your room number.');
      return;
    }
    if (loginMode === 'GOOGLE') {
      if (!firebaseIdToken) {
        setSubmitError('Tap Continue with Google first, or switch to Password.');
        return;
      }
    } else {
      const pwCheck = validateNewPassword(
        password,
        { name, phone: phone.trim(), email: email.trim() || undefined },
        'Password'
      );
      if (!pwCheck.valid) {
        setSubmitError(pwCheck.message || `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
        return;
      }
      if (password !== confirmPassword) {
        setSubmitError('Passwords do not match.');
        return;
      }
    }

    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        registrationId: number;
        status: 'PENDING';
        roomNumber: string;
        ownerContact: { name: string; phone: string };
        message: string;
      }>(`/api/public/join/${encodeURIComponent(slug)}/submit`, {
        method: 'POST',
        body: JSON.stringify({
          joinCode,
          name: name.trim(),
          phone: digits.slice(-10),
          email: email.trim() || undefined,
          collegeOrWorkplace: collegeOrWorkplace.trim(),
          roomId,
          joiningMonth: joiningMonth || undefined,
          ...(loginMode === 'GOOGLE'
            ? { firebaseIdToken }
            : { password }),
          ...(resubmitMode ? { resubmit: true } : {}),
        }),
      });
      setResubmitMode(false);
      setStatusCard({
        status: 'PENDING',
        ownerContact: res.ownerContact,
        message: res.message,
        registration: {
          id: res.registrationId,
          name: name.trim(),
          phone: digits.slice(-10),
          email: email.trim() || googleEmail || null,
          collegeOrWorkplace: collegeOrWorkplace.trim(),
          roomId,
          roomNumber: res.roomNumber,
          bedLabel: null,
          joiningMonth: joiningMonth || null,
          loginType: loginMode,
          createdAt: new Date().toISOString(),
          reviewedAt: null,
        },
      });
    } catch (err: any) {
      const data = err?.data;
      if (
        data &&
        (data.code === 'REGISTRATION_ALREADY_PENDING' ||
          data.code === 'REGISTRATION_ALREADY_APPROVED' ||
          data.code === 'REGISTRATION_PREVIOUSLY_REJECTED' ||
          data.code === 'REGISTRATION_UNCHANGED_RESUBMIT')
      ) {
        setSubmitError(err?.message || 'Duplicate registration blocked.');
        setStatusCard({
          status: data.status,
          rejectionReason: data.rejectionReason,
          ownerContact: data.ownerContact,
          registration: data.registration,
          message: err.message,
        });
      } else if (data?.code === 'GOOGLE_SIGNIN_FAILED') {
        setFirebaseIdToken('');
        setGoogleEmail('');
        setLoginMode('PASSWORD');
        setGoogleErrorMsg('Something wrong with Google Sign-In. Please try Password instead.');
        setSubmitError('Something wrong with Google Sign-In. Please try Password instead.');
      } else {
        setSubmitError(err?.message || 'Submission failed. Please check your details.');
      }
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const startResubmitFromRejected = () => {
    if (statusCard?.registration) {
      const r = statusCard.registration;
      if (r.name) setName(r.name);
      if (r.phone) setPhone(r.phone);
      if (r.email) setEmail(r.email);
      if (r.collegeOrWorkplace) setCollegeOrWorkplace(r.collegeOrWorkplace);
      if (r.roomId) setRoomId(r.roomId);
      if (r.joiningMonth) setJoiningMonth(r.joiningMonth);
    }
    setResubmitMode(true);
    setStatusCard(null);
    setSubmitError(null);
  };

  return (
    <div className="pg-canvas-grid flex min-h-dvh flex-col justify-center px-4 py-8 sm:py-12">
      <SeoHead
        title={meta?.propertyName ? `Join ${meta.propertyName} | PGMantra` : 'Hostel Resident Registration | PGMantra'}
        description="Quick hostel resident registration on PGMantra."
        canonicalPath={`/join/${slug}`}
        robots="noindex,nofollow"
      />

      <div className="mx-auto w-full max-w-md space-y-5">
        <div className="flex justify-center">
          <PgMantraaLogo />
        </div>

        <div className="pg-card-static overflow-hidden p-5 sm:p-7">
          {metaLoading ? (
            <div className="space-y-3 py-6 text-center text-sm text-slate-500 dark:text-slate-400">
              Loading hostel details...
            </div>
          ) : metaError ? (
            <div className="space-y-3 py-4 text-center">
              <AlertCircle className="mx-auto h-8 w-8 text-rose-500" />
              <h1 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                Registration Link Unavailable
              </h1>
              <p className="text-xs text-slate-600 dark:text-slate-300">{metaError}</p>
            </div>
          ) : meta && !meta.selfRegistrationEnabled ? (
            <div className="space-y-3 py-4 text-center">
              <Building2 className="mx-auto h-8 w-8 text-amber-500" />
              <h1 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                {meta.propertyName}
              </h1>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                Self-registration is currently turned off for this hostel. Please contact your hostel owner or warden.
              </p>
              <Link to="/login" className="pg-btn-secondary inline-flex min-h-10 px-4 py-2 text-xs">
                Already Approved? Sign In
              </Link>
            </div>
          ) : !verifiedHostel ? (
            <form onSubmit={handleVerifyCode} className="space-y-4">
              <div className="text-center">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-3 py-1 text-[11px] font-semibold text-[#065F46] dark:text-emerald-300">
                  <Building2 className="h-3.5 w-3.5" />
                  <span>{meta?.propertyName || 'Hostel Registration'}</span>
                </span>
                <h1 className="mt-3 font-display text-xl font-bold text-slate-900 dark:text-white">
                  Enter Hostel Join Code
                </h1>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Enter the 4-digit code shared in your hostel WhatsApp group.
                </p>
              </div>

              {verifyError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs font-medium text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{verifyError}</span>
                </div>
              )}

              <div>
                <label htmlFor="join-code-input" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  4-Digit Join Code *
                </label>
                <div className="relative mt-1.5">
                  <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    id="join-code-input"
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    required
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="e.g. 4821"
                    className="pg-input h-12 w-full pl-10 text-center font-mono text-xl font-bold tracking-[0.45em]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={verifyingCode || joinCode.length !== 4}
                className="pg-btn-primary min-h-12 w-full justify-center text-sm disabled:opacity-50"
              >
                {verifyingCode ? 'Verifying...' : 'Continue'}
              </button>

              <p className="text-center text-[11px] text-slate-500 dark:text-slate-400">
                Already approved?{' '}
                <Link to="/login" className="font-semibold text-[#065F46] hover:underline dark:text-emerald-400">
                  Sign in here
                </Link>
              </p>
            </form>
          ) : statusCard && statusCard.status !== 'NOT_FOUND' ? (
            <div className="space-y-4">
              {submitError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs font-medium text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{submitError}</span>
                </div>
              )}
              {statusCard.status === 'PENDING' && (
                <div className="space-y-3 rounded-2xl border border-amber-400/50 bg-amber-50/75 p-4 dark:border-amber-600/40 dark:bg-amber-950/25">
                  <div className="flex items-start gap-2.5">
                    <Clock className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div>
                      <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                        Waiting for Owner Verification
                      </h2>
                      <p className="mt-1 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                        Your hostel owner has not verified your registration yet. Please contact your hostel owner to approve and activate your portal account.
                      </p>
                    </div>
                  </div>
                  {statusCard.registration && (
                    <div className="rounded-xl border border-amber-200/80 bg-white/90 p-3 text-xs dark:border-amber-800/40 dark:bg-slate-900/80">
                      <p className="font-semibold text-slate-900 dark:text-white">
                        {formatTitleCase(statusCard.registration.name)} · {statusCard.registration.phone}
                      </p>
                      <p className="mt-0.5 text-slate-600 dark:text-slate-400">
                        Requested Room {statusCard.registration.roomNumber || '—'} · Submitted{' '}
                        {formatDateIN(statusCard.registration.createdAt)}
                      </p>
                    </div>
                  )}
                  {statusCard.ownerContact?.phone && (
                    <a
                      href={`tel:${statusCard.ownerContact.phone.replace(/\D/g, '')}`}
                      className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500"
                    >
                      <Phone className="h-3.5 w-3.5" />
                      <span>
                        Contact {statusCard.ownerContact.name || 'Owner'} ({statusCard.ownerContact.phone})
                      </span>
                    </a>
                  )}
                </div>
              )}

              {statusCard.status === 'REJECTED' && (
                <div className="space-y-3 rounded-2xl border border-rose-400/50 bg-rose-50/80 p-4 dark:border-rose-700/50 dark:bg-rose-950/30">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" />
                    <div>
                      <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                        Registration Declined
                      </h2>
                      <p className="mt-1 text-xs text-rose-800 dark:text-rose-200">
                        {statusCard.rejectionReason
                          ? `Owner reason: "${statusCard.rejectionReason}"`
                          : 'Your submission was declined by the hostel owner.'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={startResubmitFromRejected}
                    className="pg-btn-primary min-h-11 w-full justify-center text-xs"
                  >
                    Fix Details &amp; Submit Again
                  </button>
                </div>
              )}

              {statusCard.status === 'APPROVED' && statusCard.registration && (
                <div className="space-y-3 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-4 dark:border-emerald-500/35 dark:bg-emerald-950/30">
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <div>
                      <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                        Approved &amp; Account Active!
                      </h2>
                      <p className="mt-1 text-xs text-slate-700 dark:text-slate-300">
                        Here are your verified hostel details (including any updates made by your owner):
                      </p>
                    </div>
                  </div>
                  <dl className="space-y-1.5 rounded-xl border border-emerald-500/25 bg-white/90 p-3 text-xs dark:border-emerald-800/40 dark:bg-slate-900/80">
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Name</dt>
                      <dd className="font-semibold text-slate-900 dark:text-white">
                        {formatTitleCase(statusCard.registration.name)}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Mobile</dt>
                      <dd className="font-mono font-semibold text-slate-900 dark:text-white">
                        {statusCard.registration.phone}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Room &amp; Bed</dt>
                      <dd className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                        {statusCard.registration.roomNumber
                          ? `Room ${statusCard.registration.roomNumber}${statusCard.registration.bedLabel ? ` · ${statusCard.registration.bedLabel}` : ''}`
                          : 'Assigned'}
                      </dd>
                    </div>
                    {statusCard.registration.collegeOrWorkplace && (
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500">College / Work</dt>
                        <dd className="text-right font-medium text-slate-800 dark:text-slate-200">
                          {statusCard.registration.collegeOrWorkplace}
                        </dd>
                      </div>
                    )}
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Login Method</dt>
                      <dd className="font-semibold text-slate-800 dark:text-slate-200">
                        {statusCard.registration.loginType === 'GOOGLE'
                          ? 'Continue with Google'
                          : 'Mobile Number + Password'}
                      </dd>
                    </div>
                  </dl>
                  <Link to="/login" className="pg-btn-primary inline-flex min-h-11 w-full items-center justify-center gap-2 text-xs">
                    <LogIn className="h-4 w-4" />
                    <span>Sign In to Student Portal</span>
                  </Link>
                </div>
              )}

              <button
                type="button"
                onClick={() => setStatusCard(null)}
                className="w-full py-2 text-center text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white"
              >
                Back to registration form
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-3 dark:border-white/10">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-[#065F46] dark:text-emerald-400">
                    {verifiedHostel.propertyName} · {verifiedHostel.city}
                  </p>
                  <h1 className="mt-0.5 font-display text-lg font-bold text-slate-900 dark:text-white">
                    {resubmitMode ? 'Update & Resubmit Details' : 'Student Registration'}
                  </h1>
                </div>
                <button
                  type="button"
                  onClick={() => setStatusCheckOpen((v) => !v)}
                  className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  {statusCheckOpen ? 'Hide Check' : 'Check Status'}
                </button>
              </div>

              {statusCheckOpen && (
                <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Already submitted? Check approval status
                  </p>
                  <div className="flex gap-2">
                    <input
                      type="tel"
                      inputMode="tel"
                      placeholder="10-digit mobile number"
                      value={statusPhone}
                      onChange={(e) => setStatusPhone(e.target.value)}
                      className="pg-input h-10 min-w-0 flex-1 text-base md:text-xs"
                    />
                    <button
                      type="button"
                      disabled={checkingStatus || statusPhone.replace(/\D/g, '').length < 10}
                      onClick={() => void handleCheckStatus(false)}
                      className="pg-btn-primary h-10 shrink-0 px-3 text-xs disabled:opacity-50"
                    >
                      <Search className="h-3.5 w-3.5" />
                      <span>Check</span>
                    </button>
                  </div>
                  {verifiedHostel.googleAuthEnabled && isFirebaseConfigured && (
                    <button
                      type="button"
                      disabled={checkingStatus}
                      onClick={() => void handleCheckStatus(true)}
                      className="w-full rounded-lg border border-slate-200 bg-white py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      Or check with Google account
                    </button>
                  )}
                  {statusCard?.status === 'NOT_FOUND' && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-300">
                      No previous submission found for that mobile/Google account. Fill in your details below.
                    </p>
                  )}
                </div>
              )}

              {submitError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs font-medium text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{submitError}</span>
                </div>
              )}

              <form onSubmit={handleSubmitRegistration} className="space-y-3.5">
                <div>
                  <label htmlFor="join-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Full Name *
                  </label>
                  <input
                    id="join-name"
                    required
                    minLength={2}
                    maxLength={120}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Rahul Sharma"
                    className="pg-input mt-1 h-11 w-full text-base md:text-sm"
                  />
                </div>

                <div>
                  <label htmlFor="join-phone" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Mobile Number (10 digits) *
                  </label>
                  <input
                    id="join-phone"
                    type="tel"
                    inputMode="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="9876543210"
                    className="pg-input mt-1 h-11 w-full font-mono text-base md:text-sm"
                  />
                </div>

                <div>
                  <label htmlFor="join-college" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    College or Workplace *
                  </label>
                  <input
                    id="join-college"
                    required
                    minLength={2}
                    maxLength={120}
                    value={collegeOrWorkplace}
                    onChange={(e) => setCollegeOrWorkplace(e.target.value)}
                    placeholder="e.g. Vignan University / TCS"
                    className="pg-input mt-1 h-11 w-full text-base md:text-sm"
                  />
                </div>

                <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/60 p-3 dark:border-slate-800 dark:bg-slate-950/50">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Select Your Room *
                    </span>
                    {roomId > 0 && (
                      <span className="font-mono text-xs font-bold text-emerald-700 dark:text-emerald-400">
                        Room {verifiedHostel.rooms.find((r) => r.id === roomId)?.roomNumber || ''}
                      </span>
                    )}
                  </div>

                  {verifiedHostel.rooms.length === 0 ? (
                    <p className="text-xs text-amber-700 dark:text-amber-300">No rooms available right now.</p>
                  ) : (
                    <>
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                        <input
                          type="search"
                          value={roomSearch}
                          onChange={(e) => setRoomSearch(e.target.value)}
                          placeholder="Search room # (e.g. 101)..."
                          aria-label="Search room number"
                          className="pg-input h-10 w-full pl-8 text-base md:text-xs"
                        />
                      </div>

                      {!roomSearch.trim() && roomFloors.length > 1 && (
                        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
                          <button
                            type="button"
                            onClick={() => setSelectedFloor('ALL')}
                            className={`min-h-8 shrink-0 rounded-full border px-2.5 text-[11px] font-semibold ${
                              selectedFloor === 'ALL'
                                ? 'border-[#065F46] bg-[#065F46] text-white'
                                : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
                            }`}
                          >
                            All ({verifiedHostel.rooms.length})
                          </button>
                          {roomFloors.map((f) => (
                            <button
                              key={f.floorNumber}
                              type="button"
                              onClick={() => setSelectedFloor(f.floorNumber)}
                              className={`min-h-8 shrink-0 rounded-full border px-2.5 text-[11px] font-semibold ${
                                selectedFloor === f.floorNumber
                                  ? 'border-[#065F46] bg-[#065F46] text-white'
                                  : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
                              }`}
                            >
                              {formatShortOrdinalFloor(f.floorNumber, `Floor ${f.floorNumber}`)} ({f.count})
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="grid max-h-48 grid-cols-2 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-3">
                        {visibleHostelRooms.map((r) => {
                          const selected = roomId === r.id;
                          return (
                            <button
                              key={r.id}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => setRoomId(r.id)}
                              className={`flex min-h-11 flex-col items-start justify-center rounded-xl border px-2.5 py-1.5 text-left transition-colors ${
                                selected
                                  ? 'border-[#065F46] bg-emerald-500/15 text-[#065F46] ring-1 ring-emerald-500/50 dark:border-emerald-400 dark:text-emerald-300'
                                  : 'border-slate-200 bg-white text-slate-800 hover:border-emerald-500/40 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100'
                              }`}
                            >
                              <span className="font-mono text-xs font-bold">Rm {r.roomNumber}</span>
                              <span className="text-[10px] opacity-75">
                                {formatShortOrdinalFloor(r.floorNumber, `Floor ${r.floorNumber}`)} · {r.isAc ? 'AC' : 'Non-AC'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>

                <div>
                  <label htmlFor="join-month" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Joining Month (Optional)
                  </label>
                  <input
                    id="join-month"
                    type="month"
                    value={joiningMonth}
                    onChange={(e) => setJoiningMonth(e.target.value)}
                    className="pg-input mt-1 h-11 w-full text-base md:text-sm"
                  />
                </div>

                <div>
                  <label htmlFor="join-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Email Address (Optional)
                  </label>
                  <input
                    id="join-email"
                    type="email"
                    inputMode="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="rahul@gmail.com"
                    className="pg-input mt-1 h-11 w-full text-base md:text-sm"
                  />
                </div>

                {/* Portal Login Setup */}
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                  <p className="text-xs font-bold text-slate-900 dark:text-white">
                    Set Your Student Portal Login *
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Once your owner approves this form, your login activates immediately.
                  </p>

                  {verifiedHostel.googleAuthEnabled && isFirebaseConfigured && (
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setGoogleErrorMsg(null);
                          setLoginMode('PASSWORD');
                        }}
                        className={`min-h-10 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                          loginMode === 'PASSWORD'
                            ? 'bg-[#065F46] text-white'
                            : 'border border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
                        }`}
                      >
                        Create Password
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setGoogleErrorMsg(null);
                          setLoginMode('GOOGLE');
                        }}
                        className={`min-h-10 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                          loginMode === 'GOOGLE'
                            ? 'bg-[#065F46] text-white'
                            : 'border border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
                        }`}
                      >
                        Use Google
                      </button>
                    </div>
                  )}

                  {googleErrorMsg && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-xl border border-amber-400/50 bg-amber-50 p-2.5 text-xs font-medium text-amber-900 dark:border-amber-600/40 dark:bg-amber-950/35 dark:text-amber-200"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{googleErrorMsg}</span>
                    </div>
                  )}

                  {loginMode === 'GOOGLE' ? (
                    <div className="space-y-2">
                      {googleEmail && firebaseIdToken ? (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-800 dark:text-emerald-200">
                          <span className="truncate font-semibold">
                            Google linked: {googleEmail} ✓
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleGoogleConnect()}
                            className="shrink-0 font-semibold underline"
                          >
                            Change
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={googleBusy}
                          onClick={() => void handleGoogleConnect()}
                          className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                        >
                          <svg aria-hidden="true" className="h-4 w-4" viewBox="0 0 48 48">
                            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.91 2.38 30.47 0 24 0 14.62 0 6.51 5.38 3.44 13.22l7.98 6.19C13.34 13.72 18.21 9.5 24 9.5z" />
                            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.27 5.48-4.78 7.18l7.73 6C44.4 37.97 46.98 31.7 46.98 24.55z" />
                            <path fill="#FBBC05" d="M11.42 28.59A14.4 14.4 0 0 1 10.65 24c0-1.59.28-3.12.77-4.59l-7.98-6.19A23.9 23.9 0 0 0 0 24c0 3.87.93 7.53 2.58 10.78l8.84-6.19z" />
                            <path fill="#34A853" d="M24 48c6.47 0 11.91-2.13 15.89-5.8l-7.73-6c-2.14 1.44-4.88 2.3-8.16 2.3-5.79 0-10.66-4.22-12.58-9.91l-8.84 6.19C6.51 42.62 14.62 48 24 48z" />
                          </svg>
                          <span>{googleBusy ? 'Connecting Google...' : 'Continue with Google'}</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div>
                        <label htmlFor="join-password" className="block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                          Password (minimum {PASSWORD_MIN_LENGTH} characters) *
                        </label>
                        <div className="relative mt-1">
                          <input
                            id="join-password"
                            type={showPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            required={loginMode === 'PASSWORD'}
                            minLength={PASSWORD_MIN_LENGTH}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className="pg-input h-11 w-full pr-10 text-base md:text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword((v) => !v)}
                            aria-label={showPassword ? 'Hide password' : 'Show password'}
                            className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:text-slate-600"
                          >
                            {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>
                      <div>
                        <label htmlFor="join-confirm-password" className="block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                          Confirm Password *
                        </label>
                        <input
                          id="join-confirm-password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          required={loginMode === 'PASSWORD'}
                          minLength={PASSWORD_MIN_LENGTH}
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          className="pg-input mt-1 h-11 w-full text-base md:text-sm"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={submitting || verifiedHostel.rooms.length === 0}
                  className="pg-btn-primary min-h-12 w-full justify-center text-sm disabled:opacity-50"
                >
                  {submitting
                    ? 'Submitting...'
                    : resubmitMode
                      ? 'Submit Updated Details'
                      : 'Submit for Owner Approval'}
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
