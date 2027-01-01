export type AppUserRole = 'OWNER' | 'MANAGER' | 'TENANT';
export type AuthenticatedRole = AppUserRole | 'ADMIN';

export const SESSION_COOKIE_NAME = 'pgdesk_session';

export function normalizeUserRole(role: unknown): AppUserRole | null {
  const value = String(role || '')
    .trim()
    .toUpperCase();
  if (value === 'OWNER' || value === 'MANAGER' || value === 'TENANT') {
    return value;
  }
  return null;
}

export function getDashboardRouteForRole(
  role: string | null | undefined
): '/tenant' | '/dashboard' | '/platform-admin' | '/' {
  if (String(role || '').trim().toUpperCase() === 'ADMIN') return '/platform-admin';
  const normalized = normalizeUserRole(role);
  if (normalized === 'TENANT') return '/tenant';
  return '/dashboard';
}

export function isRoleAllowedOnPath(role: AppUserRole, pathname: string): boolean {
  if (pathname.startsWith('/tenant')) return role === 'TENANT';
  if (pathname.startsWith('/dashboard')) return role === 'OWNER' || role === 'MANAGER';
  return true;
}

export function normalizePhone10(raw: string | null | undefined): string {
  const digitsOnly = String(raw || '').replace(/\D/g, '');
  if (digitsOnly.length === 12 && digitsOnly.startsWith('91')) {
    return digitsOnly.slice(2);
  }
  if (digitsOnly.length === 11 && digitsOnly.startsWith('0')) {
    return digitsOnly.slice(1);
  }
  if (digitsOnly.length > 10) {
    return digitsOnly.slice(-10);
  }
  return digitsOnly;
}

export function normalizeLoginIdentifier(raw: string): {
  identifier: string;
  normalizedPhone: string;
} {
  const identifier = raw.trim().toLowerCase();
  if (identifier.includes('@')) {
    return { identifier, normalizedPhone: '' };
  }
  const normalizedPhone = normalizePhone10(identifier);
  return { identifier, normalizedPhone };
}

export function isEmbeddedAuthRequest(
  headers: Record<string, string | string[] | undefined>,
  hostHeader?: string
): boolean {
  const firstHeader = (key: string): string => {
    const raw = headers[key];
    if (Array.isArray(raw)) return String(raw[0] || '');
    return String(raw || '');
  };

  if (firstHeader('x-pgdesk-embedded').trim() === '1') {
    return true;
  }

  const secFetchDest = firstHeader('sec-fetch-dest').trim().toLowerCase();
  if (secFetchDest === 'iframe') {
    return true;
  }

  const secFetchSite = firstHeader('sec-fetch-site').trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return true;
  }

  const originHeader = firstHeader('origin').trim();
  const host = String(hostHeader || firstHeader('host')).trim();
  if (originHeader && host) {
    try {
      const originHost = new URL(originHeader).host;
      if (originHost && originHost !== host) {
        return true;
      }
    } catch {
      // Ignore malformed Origin header
    }
  }

  return false;
}

export function computeSessionCookiePolicy(params: {
  isProduction: boolean;
  isHttps: boolean;
  isEmbedded: boolean;
}): {
  sameSite: 'none' | 'lax';
  secure: boolean;
  cookieOnly: boolean;
} {
  const secure = Boolean(params.isHttps || params.isProduction);
  if (params.isEmbedded) {
    return {
      sameSite: secure ? 'none' : 'lax',
      secure,
      cookieOnly: false,
    };
  }
  if (params.isProduction) {
    return {
      sameSite: 'lax',
      secure,
      cookieOnly: true,
    };
  }
  return {
    sameSite: params.isHttps ? 'none' : 'lax',
    secure: params.isHttps,
    cookieOnly: false,
  };
}

export interface ClassifiedAuthError {
  code: string;
  message: string;
  isNetwork: boolean;
  isProfileError: boolean;
  requiresVerification: boolean;
}

export function classifyGoogleSessionExchangeError(error: unknown): ClassifiedAuthError {
  const anyErr = error as {
    status?: number;
    message?: string;
    data?: { code?: string };
  } | null;
  const status = typeof anyErr?.status === 'number' ? anyErr.status : undefined;
  const code = String(anyErr?.data?.code || '');

  if (status === 401 || code === 'GOOGLE_SESSION_EXPIRED') {
    return {
      code: 'GOOGLE_SESSION_EXPIRED',
      message: 'Your Google sign-in session has expired or is no longer valid. Please sign in again.',
      isNetwork: false,
      isProfileError: false,
      requiresVerification: false,
    };
  }
  if (status === 403) {
    if (code === 'INVITATION_PENDING') {
      return {
        code: 'INVITATION_PENDING',
        message:
          anyErr?.message ||
          'You have a pending invite — please open your invite link from WhatsApp or Email to activate your account with Google.',
        isNetwork: false,
        isProfileError: false,
        requiresVerification: false,
      };
    }
    if (code === 'ACCOUNT_NOT_FOUND') {
      return {
        code: 'ACCOUNT_NOT_FOUND',
        message:
          anyErr?.message ||
          'No PGMantra account is linked to this Google email yet. Sign in with your phone/email and password first, then link Google in Account Settings.',
        isNetwork: false,
        isProfileError: false,
        requiresVerification: false,
      };
    }
    return {
      code: code === 'GOOGLE_DEMO_ACCESS_REQUIRED'
        ? 'GOOGLE_DEMO_ACCESS_REQUIRED'
        : 'GOOGLE_ACCOUNT_NOT_PERMITTED',
      message: code === 'GOOGLE_DEMO_ACCESS_REQUIRED'
        ? 'PGMantra is not yet publicly released. Please contact the administrator to request demo access.'
        : 'Your account is disabled or is not permitted to use Google Sign-In.',
      isNetwork: false,
      isProfileError: false,
      requiresVerification: false,
    };
  }
  if (status === 0 || code === 'NETWORK_ERROR') {
    return {
      code: 'GOOGLE_SESSION_NETWORK_ERROR',
      message: 'Could not reach PGMantra while completing Google Sign-In. Please check your connection and try again.',
      isNetwork: true,
      isProfileError: false,
      requiresVerification: false,
    };
  }
  if (status !== undefined && status >= 500) {
    return {
      code: 'GOOGLE_SESSION_SERVER_ERROR',
      message: 'PGMantra could not create your Google Sign-In session. Please try again.',
      isNetwork: false,
      isProfileError: false,
      requiresVerification: false,
    };
  }
  return {
    code: 'GOOGLE_SESSION_FAILED',
    message: 'Google Sign-In failed before a valid application session could be created.',
    isNetwork: false,
    isProfileError: false,
    requiresVerification: false,
  };
}

export async function rethrowAfterGoogleDemoAccessDenied(
  error: unknown,
  signOut: () => Promise<unknown>
): Promise<never> {
  const errorCode = (error as { data?: { code?: unknown } } | null)?.data?.code;
  if (errorCode === 'GOOGLE_DEMO_ACCESS_REQUIRED') {
    try {
      await signOut();
    } catch (signOutError) {
      console.error('Failed to sign out rejected Firebase user:', signOutError);
    }
  }
  throw error;
}

export function classifyAuthError(err: unknown, fallback = 'Sign in failed. Please try again.'): ClassifiedAuthError {
  const anyErr = err as { status?: number; message?: string; data?: { code?: string; requiresOtp?: boolean } } | null;
  const code = String(anyErr?.data?.code || '');
  const rawMessage = String(anyErr?.message || '').trim();
  const status = typeof anyErr?.status === 'number' ? anyErr.status : undefined;

  if (
    code === 'NETWORK_ERROR' ||
    status === 0 ||
    err instanceof TypeError ||
    /failed to fetch|networkerror|load failed|network request failed/i.test(rawMessage)
  ) {
    return {
      code: 'NETWORK_ERROR',
      message: 'Unable to reach the PGMantra server. Check your internet connection and try again.',
      isNetwork: true,
      isProfileError: false,
      requiresVerification: false,
    };
  }

  if (code === 'PROFILE_LOAD_FAILED') {
    return {
      code: 'PROFILE_LOAD_FAILED',
      message:
        rawMessage || 'Login successful, but your account profile could not be loaded. Please contact support.',
      isNetwork: false,
      isProfileError: true,
      requiresVerification: false,
    };
  }

  if (code === 'EMAIL_NOT_VERIFIED' || anyErr?.data?.requiresOtp) {
    return {
      code: 'EMAIL_NOT_VERIFIED',
      message: rawMessage || 'Please confirm your email address before signing in.',
      isNetwork: false,
      isProfileError: false,
      requiresVerification: true,
    };
  }

  if (code === 'AUTH_UNAUTHORIZED_DOMAIN' || rawMessage.includes('auth/unauthorized-domain')) {
    return {
      code: 'AUTH_UNAUTHORIZED_DOMAIN',
      message:
        'Google Sign-In is not authorized for this preview domain yet. Sign in with email and password, or add this domain to Firebase Authorized Domains.',
      isNetwork: false,
      isProfileError: false,
      requiresVerification: false,
    };
  }

  if (code === 'AUTH_POPUP_BLOCKED' || rawMessage.includes('auth/popup-blocked') || rawMessage.includes('auth/popup-closed-by-user')) {
    return {
      code: 'AUTH_POPUP_BLOCKED',
      message:
        'Google Sign-In popup was blocked or closed in this preview frame. Please allow popups or sign in with your email and password.',
      isNetwork: false,
      isProfileError: false,
      requiresVerification: false,
    };
  }

  return {
    code: code || (status === 401 ? 'INVALID_CREDENTIALS' : 'AUTH_ERROR'),
    message: rawMessage || fallback,
    isNetwork: false,
    isProfileError: false,
    requiresVerification: false,
  };
}
