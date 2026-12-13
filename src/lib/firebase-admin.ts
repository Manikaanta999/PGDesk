import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { logServerError } from '../server/safeLogger.ts';

const projectId = process.env.FIREBASE_PROJECT_ID || firebaseConfig?.projectId || '';
let adminAuthInstance: Auth | null = null;

if (projectId) {
  try {
    const app = getApps().length ? getApps()[0] : initializeApp({ projectId });
    adminAuthInstance = getAuth(app);
  } catch {
    adminAuthInstance = null;
  }
}

export const adminAuth = adminAuthInstance;

export type FirebaseRefreshTokenRevocationResult =
  | { ok: true }
  | { ok: false; reason: 'FIREBASE_ADMIN_UNAVAILABLE' | 'REVOCATION_FAILED' };

interface FirebaseRevocationAdmin {
  revokeRefreshTokens(uid: string): Promise<void>;
}

export async function revokeFirebaseRefreshTokens(
  uid: string | null | undefined,
  admin: FirebaseRevocationAdmin | null = adminAuthInstance
): Promise<FirebaseRefreshTokenRevocationResult> {
  if (!uid) return { ok: true };
  if (!admin) return { ok: false, reason: 'FIREBASE_ADMIN_UNAVAILABLE' };

  try {
    await admin.revokeRefreshTokens(uid);
    return { ok: true };
  } catch (err) {
    logServerError('firebase.refresh_token_revocation_failed', err);
    return { ok: false, reason: 'REVOCATION_FAILED' };
  }
}
