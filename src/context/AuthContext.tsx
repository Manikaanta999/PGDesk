import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut as firebaseSignOut } from 'firebase/auth';
import { ApiError, apiFetch, getStoredToken, setStoredToken } from '../lib/api';
import { AuthTestingPolicy, FORGOT_PASSWORD_UNAVAILABLE_MESSAGE } from '../lib/authPolicy';
import {
  AppUserRole,
  AuthenticatedRole,
  classifyGoogleSessionExchangeError,
  rethrowAfterGoogleDemoAccessDenied,
} from '../lib/authRoles';
import { auth, googleAuthProvider } from '../lib/firebase';

export interface SessionUser {
  id: number;
  organizationId: number;
  name: string;
  email: string | null;
  phone: string | null;
  photoUrl?: string | null;
  role: AuthenticatedRole;
  assignedPropertyIds: number[];
}

export interface SessionOrg {
  id: number;
  name: string;
  slug: string;
  brandColor: string;
  upiId: string;
  upiPayeeName: string;
  gstin?: string;
  gstRatePct?: number;
  planTier?: string;
  accountTier?: 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE';
  commercialClassification?: string;
  subscriptionStatus?: string;
  pilotEntitlement?: boolean;
  trialStartedAt?: string | null;
  trialEndsAt?: string | null;
  billingDayDefault: number;
  dueDaysAfterInvoice: number;
  lateFeePerDay: number;
  graceDays: number;
  noticePeriodDays: number;
  phone: string;
  email: string;
  address: string;
  bankDetails?: string;
  paymentInstructions?: string;
  defaultTenantInviteChannel?: 'WHATSAPP' | 'EMAIL' | 'BOTH';
  whatsappAutomationEnabled?: boolean;
  whatsappAutomationTriggers?: {
    rentReminder: boolean;
    paymentReceipt: boolean;
    overdueReminder: boolean;
    proofRejectedOrReversed: boolean;
    tenantInvite: boolean;
  };
}

const DEFAULT_AUTH_POLICY: AuthTestingPolicy = {
  emailVerificationEnabled: false,
  smsOtpEnabled: false,
  passwordResetEmailEnabled: false,
  forgotPasswordMessage: FORGOT_PASSWORD_UNAVAILABLE_MESSAGE,
};

export interface AuthContextValue {
  user: SessionUser | null;
  organization: SessionOrg | null;
  demoModeEnabled: boolean;
  googleAuthEnabled: boolean;
  authPolicy: AuthTestingPolicy;
  loading: boolean;
  darkMode: boolean;
  toggleDarkMode: () => void;
  snowEnabled?: boolean;
  toggleSnow?: () => void;
  refreshSession: () => Promise<SessionUser | null>;
  applySessionToken: (token?: string, cookieOnly?: boolean) => void;
  loginWithCredentials: (identifier: string, password: string) => Promise<SessionUser>;
  acceptInvitation: (token: string, password: string, email?: string) => Promise<SessionUser>;
  acceptInvitationWithGoogle?: (token: string) => Promise<SessionUser>;
  linkGoogleAccount?: () => Promise<{ email: string | null; message: string }>;
  requestAccountOtp?: (email: string) => Promise<{ ok: boolean; message: string }>;
  verifyTenantOtp: (email: string, otp: string) => Promise<SessionUser>;
  forgotPassword: (identifier: string) => Promise<{ ok: boolean; message: string }>;
  resetPassword: (payload: { identifier: string; code: string; newPassword: string }) => Promise<{ ok: boolean; message: string }>;
  loginDemo: (role: 'OWNER' | 'MANAGER' | 'TENANT') => Promise<SessionUser>;
  loginWithGoogle: () => Promise<SessionUser | null>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue>({
  user: null,
  organization: null,
  demoModeEnabled: false,
  googleAuthEnabled: false,
  authPolicy: DEFAULT_AUTH_POLICY,
  loading: true,
  darkMode: false,
  toggleDarkMode: () => {},
  snowEnabled: false,
  toggleSnow: () => {},
  refreshSession: async () => null,
  applySessionToken: () => {},
  loginWithCredentials: async () => {
    throw new Error('AuthProvider not mounted');
  },
  acceptInvitation: async () => {
    throw new Error('AuthProvider not mounted');
  },
  verifyTenantOtp: async () => {
    throw new Error('AuthProvider not mounted');
  },
  forgotPassword: async () => {
    throw new Error('AuthProvider not mounted');
  },
  resetPassword: async () => {
    throw new Error('AuthProvider not mounted');
  },
  loginDemo: async () => {
    throw new Error('AuthProvider not mounted');
  },
  loginWithGoogle: async () => null,
  logout: async () => {},
  logoutAll: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [organization, setOrganization] = useState<SessionOrg | null>(null);
  const [demoModeEnabled, setDemoModeEnabled] = useState<boolean>(false);
  const [authPolicy, setAuthPolicy] = useState<AuthTestingPolicy>(DEFAULT_AUTH_POLICY);
  const [loading, setLoading] = useState(true);
  const manualAuthBusyRef = useRef(false);
  const [darkMode, setDarkMode] = useState(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem('pgdesk_theme') === 'dark';
  });
  const [snowEnabled, setSnowEnabled] = useState(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem('pgdesk_snow') === 'true';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
      localStorage.setItem('pgdesk_theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('pgdesk_theme', 'light');
    }
  }, [darkMode]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    localStorage.setItem('pgdesk_snow', snowEnabled ? 'true' : 'false');
  }, [snowEnabled]);

  const toggleDarkMode = useCallback(() => {
    if (typeof document !== 'undefined') {
      const root = document.documentElement;
      root.setAttribute('data-theme-switching', '1');
      setDarkMode((d) => !d);
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          root.removeAttribute('data-theme-switching');
        });
      });
      return;
    }
    setDarkMode((d) => !d);
  }, []);

  const toggleSnow = useCallback(() => {
    setSnowEnabled((s) => !s);
  }, []);

  const refreshSession = useCallback(async (throwOnProfileError = false): Promise<SessionUser | null> => {
    try {
      const data = await apiFetch<{
        user: SessionUser | null;
        organization?: SessionOrg | null;
        demoModeEnabled?: boolean;
        authPolicy?: AuthTestingPolicy;
      }>('/api/auth/me');
      setUser(data.user);
      setOrganization(data.organization ?? null);
      setDemoModeEnabled(Boolean(data.demoModeEnabled));
      if (data.authPolicy) {
        setAuthPolicy(data.authPolicy);
      }
      return data.user;
    } catch (err) {
      setUser(null);
      setOrganization(null);
      if (throwOnProfileError) {
        throw err;
      }
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
    if (!auth) return;
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      if (fbUser && !manualAuthBusyRef.current && !getStoredToken()) {
        void refreshSession();
      }
    });
    return () => unsub();
  }, [refreshSession]);

  const applySessionToken = useCallback((token?: string, cookieOnly?: boolean) => {
    if (cookieOnly || !token) {
      setStoredToken(null);
    } else {
      setStoredToken(token);
    }
  }, []);

  const applyAuthResult = useCallback(
    (res: { user: SessionUser; organization?: SessionOrg | null; token?: string; cookieOnly?: boolean }) => {
      applySessionToken(res.token, res.cookieOnly);
      setUser(res.user);
      setOrganization(res.organization ?? null);
      setLoading(false);
      return res.user;
    },
    [applySessionToken]
  );

  const loginWithCredentials = useCallback(
    async (identifier: string, password: string): Promise<SessionUser> => {
      manualAuthBusyRef.current = true;
      try {
        if (auth?.currentUser) {
          await firebaseSignOut(auth).catch(() => {});
        }
        const normalizedIdentifier = identifier.trim();
        const res = await apiFetch<{
          user: SessionUser;
          organization?: SessionOrg | null;
          token?: string;
          cookieOnly?: boolean;
        }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ identifier: normalizedIdentifier, password }),
        });
        if (!res.user || !res.organization) {
          throw new ApiError(
            'Login successful, but your account profile could not be loaded. Please contact support.',
            500,
            { code: 'PROFILE_LOAD_FAILED' }
          );
        }
        return applyAuthResult(res);
      } finally {
        manualAuthBusyRef.current = false;
      }
    },
    [applyAuthResult]
  );

  const acceptInvitation = useCallback(
    async (token: string, password: string, email?: string): Promise<SessionUser> => {
      if (auth?.currentUser) {
        await firebaseSignOut(auth).catch(() => {});
      }
      const res = await apiFetch<{
        user: SessionUser;
        organization?: SessionOrg | null;
        token?: string;
        cookieOnly?: boolean;
      }>('/api/invitations/accept', {
        method: 'POST',
        body: JSON.stringify({
          token,
          password,
          ...(email && email.trim() ? { email: email.trim() } : {}),
        }),
      });
      if (!res.user || !res.organization) {
        throw new ApiError('Invitation could not be accepted.', 400);
      }
      return applyAuthResult(res);
    },
    [applyAuthResult]
  );

  const acceptInvitationWithGoogle = useCallback(
    async (token: string): Promise<SessionUser> => {
      if (!auth || !googleAuthProvider) {
        throw new Error('Google Sign-In is not configured for this deployment.');
      }
      const firebaseAuth = auth;
      manualAuthBusyRef.current = true;
      try {
        if (firebaseAuth.currentUser) {
          await firebaseSignOut(firebaseAuth).catch(() => {});
        }
        let fbToken = '';
        try {
          const credential = await signInWithPopup(firebaseAuth, googleAuthProvider);
          fbToken = await credential.user.getIdToken();
        } catch (fbErr: any) {
          const fbCode = String(fbErr?.code || '');
          if (fbCode === 'auth/unauthorized-domain') {
            throw new ApiError(
              'Google Sign-In is not authorized for this domain yet.',
              403,
              { code: 'AUTH_UNAUTHORIZED_DOMAIN' }
            );
          }
          if (fbCode === 'auth/popup-blocked' || fbCode === 'auth/popup-closed-by-user') {
            throw new ApiError(
              'Google Sign-In popup was blocked or closed. Please allow popups or set a password below.',
              400,
              { code: 'AUTH_POPUP_BLOCKED' }
            );
          }
          throw fbErr;
        }
        if (!fbToken) {
          throw new ApiError('Could not retrieve Google sign-in token. Please try again.', 401);
        }
        try {
          const res = await apiFetch<{
            user: SessionUser;
            organization?: SessionOrg | null;
            token?: string;
            cookieOnly?: boolean;
          }>('/api/invitations/accept-google', {
            method: 'POST',
            body: JSON.stringify({ token, firebaseIdToken: fbToken }),
          });
          if (!res.user || !res.organization) {
            throw new ApiError('Invitation could not be accepted.', 400);
          }
          return applyAuthResult(res);
        } catch (err) {
          await firebaseSignOut(firebaseAuth).catch(() => {});
          throw err;
        }
      } finally {
        manualAuthBusyRef.current = false;
      }
    },
    [applyAuthResult]
  );

  const linkGoogleAccount = useCallback(async (): Promise<{ email: string | null; message: string }> => {
    if (!auth || !googleAuthProvider) {
      throw new Error('Google Sign-In is not configured for this deployment.');
    }
    const firebaseAuth = auth;
    manualAuthBusyRef.current = true;
    try {
      if (firebaseAuth.currentUser) {
        await firebaseSignOut(firebaseAuth).catch(() => {});
      }
      let fbToken = '';
      try {
        const credential = await signInWithPopup(firebaseAuth, googleAuthProvider);
        fbToken = await credential.user.getIdToken();
      } catch (fbErr: any) {
        const fbCode = String(fbErr?.code || '');
        if (fbCode === 'auth/popup-blocked' || fbCode === 'auth/popup-closed-by-user') {
          throw new ApiError('Google popup was blocked or closed. Please allow popups and try again.', 400);
        }
        throw fbErr;
      }
      if (!fbToken) {
        throw new ApiError('Google token verification failed. Please try again.', 401);
      }
      const res = await apiFetch<{ ok: boolean; email: string | null; message: string }>('/api/account/link-google', {
        method: 'POST',
        body: JSON.stringify({ firebaseIdToken: fbToken }),
      });
      await firebaseSignOut(firebaseAuth).catch(() => {});
      await refreshSession();
      return { email: res.email ?? null, message: res.message };
    } finally {
      manualAuthBusyRef.current = false;
    }
  }, [refreshSession]);

  const requestAccountOtp = useCallback(async (email: string) => {
    return apiFetch<{ ok: boolean; message: string }>('/api/auth/request-otp', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  }, []);

  const verifyTenantOtp = useCallback(
    async (email: string, otp: string): Promise<SessionUser> => {
      const res = await apiFetch<{
        user: SessionUser;
        organization?: SessionOrg | null;
        token?: string;
        cookieOnly?: boolean;
      }>('/api/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({ email, otp }),
      });
      return applyAuthResult(res);
    },
    [applyAuthResult]
  );

  const forgotPassword = useCallback(async (identifier: string) => {
    return apiFetch<{ ok: boolean; message: string }>('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ identifier }),
    });
  }, []);

  const resetPassword = useCallback(
    async (payload: { identifier: string; code: string; newPassword: string }) => {
      return apiFetch<{ ok: boolean; message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    []
  );

  const loginDemo = useCallback(
    async (role: 'OWNER' | 'MANAGER' | 'TENANT'): Promise<SessionUser> => {
      if (auth?.currentUser) {
        await firebaseSignOut(auth).catch(() => {});
      }
      const res = await apiFetch<{
        user: SessionUser;
        organization?: SessionOrg | null;
        token?: string;
        cookieOnly?: boolean;
      }>('/api/auth/demo', {
        method: 'POST',
        body: JSON.stringify({ role }),
      });
      return applyAuthResult(res);
    },
    [applyAuthResult]
  );

  const loginWithGoogle = useCallback(async (): Promise<SessionUser | null> => {
    if (!auth || !googleAuthProvider) {
      throw new Error('Google Sign-In is not configured for this deployment.');
    }
    const firebaseAuth = auth;
    manualAuthBusyRef.current = true;
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' }).catch((error) => {
        console.error('Could not revoke the server session during logout:', error);
      });
      setStoredToken(null);
      let fbToken = '';
      try {
        const credential = await signInWithPopup(firebaseAuth, googleAuthProvider);
        fbToken = await credential.user.getIdToken();
      } catch (fbErr: any) {
        const fbCode = String(fbErr?.code || '');
        if (fbCode === 'auth/unauthorized-domain') {
          throw new ApiError(
            'Google Sign-In is not authorized for this preview domain yet. Sign in with email and password, or add this domain to Firebase Authorized Domains.',
            403,
            { code: 'AUTH_UNAUTHORIZED_DOMAIN' }
          );
        }
        if (fbCode === 'auth/popup-blocked' || fbCode === 'auth/popup-closed-by-user') {
          throw new ApiError(
            'Google Sign-In popup was blocked or closed in this preview frame. Please allow popups or sign in with your email and password.',
            400,
            { code: 'AUTH_POPUP_BLOCKED' }
          );
        }
        throw fbErr;
      }
      if (!fbToken) {
        throw new ApiError(
          'Your Google sign-in session has expired or is no longer valid. Please sign in again.',
          401,
          { code: 'GOOGLE_SESSION_EXPIRED' }
        );
      }
      try {
        const sessionResult = await apiFetch<{
          user: SessionUser;
          organization?: SessionOrg | null;
          token?: string;
          cookieOnly?: boolean;
        }>('/api/auth/google/session', {
          method: 'POST',
          headers: { Authorization: `Bearer ${fbToken}` },
        });
        applyAuthResult(sessionResult);
        return sessionResult.user;
      } catch (error: unknown) {
        await firebaseSignOut(firebaseAuth).catch(() => {});
        setStoredToken(null);
        await rethrowAfterGoogleDemoAccessDenied(error, () => firebaseSignOut(firebaseAuth));
        const classified = classifyGoogleSessionExchangeError(error);
        throw new ApiError(classified.message, (error as { status?: number })?.status ?? 500, {
          code: classified.code,
        });
      }
    } finally {
      manualAuthBusyRef.current = false;
    }
  }, [refreshSession]);

  const logout = useCallback(async () => {
    manualAuthBusyRef.current = true;
    try {
      const applicationToken = getStoredToken();
      const logoutHeaders: HeadersInit = applicationToken
        ? { Authorization: `Bearer ${applicationToken}` }
        : {};
      try {
        await apiFetch('/api/auth/logout', { method: 'POST', headers: logoutHeaders });
      } catch {
        // Best-effort server revocation; always clear local client session so the user is never trapped signed in.
      } finally {
        setStoredToken(null);
        if (auth?.currentUser) {
          await firebaseSignOut(auth).catch(() => {});
        }
        setUser(null);
        setOrganization(null);
      }
    } finally {
      manualAuthBusyRef.current = false;
    }
  }, []);

  const logoutAll = useCallback(async () => {
    manualAuthBusyRef.current = true;
    let serverLogoutSucceeded = false;
    try {
      const applicationToken = getStoredToken();
      const logoutHeaders: HeadersInit = applicationToken
        ? { Authorization: `Bearer ${applicationToken}` }
        : {};
      try {
        await apiFetch('/api/auth/logout-all', { method: 'POST', headers: logoutHeaders });
        serverLogoutSucceeded = true;
      } catch (error) {
        throw error instanceof ApiError
          ? error
          : new ApiError('Logout from all devices could not complete. Please try again.', 500, {
              code: 'LOGOUT_ALL_FAILED',
            });
      } finally {
        if (serverLogoutSucceeded) {
          setStoredToken(null);
          if (auth?.currentUser) {
            await firebaseSignOut(auth).catch(() => {});
          }
          setUser(null);
          setOrganization(null);
        }
      }
    } finally {
      manualAuthBusyRef.current = false;
    }
  }, []);

  const googleAuthEnabled = Boolean(auth && googleAuthProvider);

  return (
    <AuthContext.Provider
      value={{
        user,
        organization,
        demoModeEnabled,
        googleAuthEnabled,
        authPolicy,
        loading,
        darkMode,
        toggleDarkMode,
        snowEnabled,
        toggleSnow,
        refreshSession,
        applySessionToken,
        loginWithCredentials,
        acceptInvitation,
        acceptInvitationWithGoogle,
        linkGoogleAccount,
        requestAccountOtp,
        verifyTenantOtp,
        forgotPassword,
        resetPassword,
        loginDemo,
        loginWithGoogle,
        logout,
        logoutAll,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
