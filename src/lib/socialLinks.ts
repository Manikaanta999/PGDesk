export type SocialPlatform = 'instagram' | 'facebook' | 'youtube';

export interface PropertySocialLinks {
  instagramUrl: string;
  facebookUrl: string;
  youtubeUrl: string;
}

export interface PropertyPublicExtras extends PropertySocialLinks {
  /** Manual vacant beds count for LISTING_ONLY owners: 0-9 exact, 10 means 10+, null means unset. */
  manualVacantBeds: number | null;
}

export const EMPTY_PROPERTY_SOCIAL_LINKS: PropertySocialLinks = {
  instagramUrl: '',
  facebookUrl: '',
  youtubeUrl: '',
};

export const EMPTY_PROPERTY_PUBLIC_EXTRAS: PropertyPublicExtras = {
  ...EMPTY_PROPERTY_SOCIAL_LINKS,
  manualVacantBeds: null,
};

export function normalizeManualVacantBeds(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < 0) return null;
  return num >= 10 ? 10 : num;
}

export function formatPublicBedAvailability(params: {
  vacantBeds: number;
  totalBeds?: number;
  vacantBedsIsTenPlus?: boolean;
  isSoftwarePowered?: boolean;
  style?: 'card' | 'overview';
}): string {
  if (params.vacantBedsIsTenPlus) {
    return params.style === 'overview' ? '10+ beds available now' : '10+ beds free';
  }
  const vacant = Math.max(0, Math.round(params.vacantBeds || 0));
  const total = Math.max(0, Math.round(params.totalBeds || 0));
  if (params.isSoftwarePowered && total > 0) {
    return params.style === 'overview'
      ? `${vacant} of ${total} beds available now`
      : `${vacant} / ${total} beds free`;
  }
  const unit = vacant === 1 ? 'bed' : 'beds';
  return params.style === 'overview'
    ? `${vacant} ${unit} available now`
    : `${vacant} ${unit} free`;
}

const PLATFORM_DOMAINS: Record<SocialPlatform, string[]> = {
  instagram: ['instagram.com', 'www.instagram.com'],
  facebook: ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.com', 'www.fb.com'],
  youtube: ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'],
};

/**
 * Normalizes a user-supplied handle or URL into a safe https URL restricted to the expected platform domain.
 * Returns `''` for empty inputs, or `null` if invalid/unsafe.
 */
export function normalizeSocialUrl(platform: SocialPlatform, rawInput: unknown): string | null {
  if (typeof rawInput !== 'string') return '';
  const trimmed = rawInput.trim();
  if (!trimmed) return '';

  // Allow @handle or simple slug shorthand (no scheme/whitespace/angle brackets)
  if (!trimmed.includes('://') && !trimmed.includes('/') && !trimmed.includes('.')) {
    const cleanHandle = trimmed.replace(/^@+/, '').trim();
    if (!/^[A-Za-z0-9._-]{2,80}$/.test(cleanHandle)) return null;
    if (platform === 'instagram') return `https://www.instagram.com/${cleanHandle}`;
    if (platform === 'facebook') return `https://www.facebook.com/${cleanHandle}`;
    return `https://www.youtube.com/@${cleanHandle}`;
  }

  const candidate = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    const hostname = parsed.hostname.toLowerCase();
    const allowed = PLATFORM_DOMAINS[platform];
    const matchesDomain = allowed.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
    );
    if (!matchesDomain) return null;
    parsed.protocol = 'https:';
    return parsed.toString();
  } catch {
    return null;
  }
}

export function sanitizePropertySocialLinks(input: {
  instagramUrl?: unknown;
  facebookUrl?: unknown;
  youtubeUrl?: unknown;
}): PropertySocialLinks {
  return {
    instagramUrl: normalizeSocialUrl('instagram', input.instagramUrl) ?? '',
    facebookUrl: normalizeSocialUrl('facebook', input.facebookUrl) ?? '',
    youtubeUrl: normalizeSocialUrl('youtube', input.youtubeUrl) ?? '',
  };
}

export function extractIndianDialDigits(phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length >= 10) return digits.slice(-10);
  return '';
}

export function buildHostelTelHref(phone: string | null | undefined): string {
  const local = extractIndianDialDigits(phone);
  return local ? `tel:+91${local}` : '';
}

export function buildHostelWhatsAppHref(
  phone: string | null | undefined,
  hostelName: string
): string {
  const local = extractIndianDialDigits(phone);
  if (!local) return '';
  const text = `Hi, I saw ${hostelName} on PGMantra and want to check room & bed availability.`;
  return `https://wa.me/91${local}?text=${encodeURIComponent(text)}`;
}
