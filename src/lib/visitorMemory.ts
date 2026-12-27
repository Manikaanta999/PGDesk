import type { HomeRole } from '../data/landingHomeCopy';

export const VISITOR_MEMORY_KEY = 'pgmantra_visitor_memory_v1';
const SESSION_COUNTED_KEY = 'pgmantra_session_counted_v1';

export interface VisitorMemory {
  visits: number;
  lastRole: HomeRole;
  lastCity?: string;
  lastHostelSlug?: string;
  lastHostelName?: string;
  updatedAt: number;
}

export function readVisitorMemory(): VisitorMemory | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(VISITOR_MEMORY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<VisitorMemory>;
    if (!parsed || typeof parsed !== 'object') return null;
    const visits = typeof parsed.visits === 'number' && parsed.visits > 0 ? parsed.visits : 1;
    const lastRole: HomeRole = parsed.lastRole === 'STUDENT' ? 'STUDENT' : 'OWNER';
    return {
      visits,
      lastRole,
      lastCity: typeof parsed.lastCity === 'string' ? parsed.lastCity : undefined,
      lastHostelSlug: typeof parsed.lastHostelSlug === 'string' ? parsed.lastHostelSlug : undefined,
      lastHostelName: typeof parsed.lastHostelName === 'string' ? parsed.lastHostelName : undefined,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

function writeVisitorMemory(next: VisitorMemory): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VISITOR_MEMORY_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage restrictions
  }
}

/**
 * Tracks distinct browser sessions cleanly without inflating counts during React StrictMode remounts.
 */
export function recordHomeVisit(): { memory: VisitorMemory; isReturningVisitor: boolean } {
  const existing = readVisitorMemory();
  const base: VisitorMemory = existing ?? {
    visits: 0,
    lastRole: 'OWNER',
    updatedAt: Date.now(),
  };

  let alreadyCountedThisSession = false;
  if (typeof window !== 'undefined') {
    try {
      alreadyCountedThisSession = window.sessionStorage.getItem(SESSION_COUNTED_KEY) === '1';
      if (!alreadyCountedThisSession) {
        window.sessionStorage.setItem(SESSION_COUNTED_KEY, '1');
      }
    } catch {
      alreadyCountedThisSession = true;
    }
  }

  const next: VisitorMemory = {
    ...base,
    visits: alreadyCountedThisSession ? Math.max(1, base.visits) : base.visits + 1,
    updatedAt: Date.now(),
  };
  writeVisitorMemory(next);

  const isReturningVisitor =
    next.visits >= 2 || Boolean(next.lastHostelSlug) || Boolean(next.lastCity);
  return { memory: next, isReturningVisitor };
}

export function updateVisitorRolePreference(role: HomeRole): void {
  const existing = readVisitorMemory();
  writeVisitorMemory({
    visits: existing?.visits ?? 1,
    lastRole: role,
    lastCity: existing?.lastCity,
    lastHostelSlug: existing?.lastHostelSlug,
    lastHostelName: existing?.lastHostelName,
    updatedAt: Date.now(),
  });
}

export function recordViewedHostelMemory(hostel: {
  slug: string;
  name: string;
  city: string;
}): void {
  const existing = readVisitorMemory();
  writeVisitorMemory({
    visits: Math.max(1, existing?.visits ?? 1),
    lastRole: existing?.lastRole ?? 'STUDENT',
    lastCity: hostel.city,
    lastHostelSlug: hostel.slug,
    lastHostelName: hostel.name,
    updatedAt: Date.now(),
  });
}
