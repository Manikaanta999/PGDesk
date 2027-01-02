export type FestivalEffectType =
  | 'sparkles'
  | 'kites'
  | 'diyas'
  | 'colors'
  | 'tricolor'
  | 'crescent'
  | 'petals'
  | 'snow';

export interface FestivalDefinition {
  id: string;
  nameEn: string;
  nameTe: string;
  icon: string;
  effectType: FestivalEffectType;
  accentColor: string;
  /** Inclusive MM-DD ranges for fixed annual festivals */
  fixedMonthDayRanges?: Array<{ start: string; end: string; peak?: string }>;
  /** Inclusive YYYY-MM-DD ranges for lunar/movable festivals (2026-2028) */
  explicitDateRanges?: Array<{ start: string; end: string; peak?: string }>;
  wishOwnerEn: string;
  wishOwnerTe: string;
  wishStudentEn: string;
  wishStudentTe: string;
  groupShareTemplateEn: string;
  groupShareTemplateTe: string;
}

export interface ResolvedFestival extends FestivalDefinition {
  year: number;
  istYmd: string;
  isPreview: boolean;
  isPeakDay: boolean;
  displayNameEn: string;
  displayNameTe: string;
  resolvedWishOwnerEn: string;
  resolvedWishOwnerTe: string;
  resolvedWishStudentEn: string;
  resolvedWishStudentTe: string;
  quietLabelEn: string;
  quietLabelTe: string;
}

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export const FESTIVALS: readonly FestivalDefinition[] = [
  {
    id: 'new_year',
    nameEn: 'New Year',
    nameTe: 'నూతన సంవత్సరం',
    icon: '✨',
    effectType: 'sparkles',
    accentColor: '#10B981',
    fixedMonthDayRanges: [{ start: '01-01', end: '01-03', peak: '01-02' }],
    wishOwnerEn: 'Steady occupancy and on-time collections in {{year}}.',
    wishOwnerTe: '{{year}}లో నిరంతర ఆక్యుపెన్సీ మరియు సమయానికి అద్దె వసూళ్లు.',
    wishStudentEn: 'A comfortable stay and clear rent records this year.',
    wishStudentTe: 'ఈ ఏడాది సౌకర్యవంతమైన వసతి మరియు స్పష్టమైన అద్దె వివరాలు.',
    groupShareTemplateEn:
      'Happy New Year {{year}} from {{hostelName}}. Wishing all residents a peaceful, healthy, and successful year ahead.',
    groupShareTemplateTe:
      '{{hostelName}} తరపున నూతన సంవత్సర శుభాకాంక్షలు {{year}}. విద్యార్థులందరికీ ఆనందం మరియు విజయాన్ని కోరుకుంటున్నాము.',
  },
  {
    id: 'sankranti',
    nameEn: 'Sankranti',
    nameTe: 'సంక్రాంతి',
    icon: '🪁',
    effectType: 'kites',
    accentColor: '#F59E0B',
    fixedMonthDayRanges: [{ start: '01-13', end: '01-16', peak: '01-15' }],
    wishOwnerEn: 'Warm Bhogi & Sankranti wishes for your hostel community.',
    wishOwnerTe: 'మీ హాస్టల్ కుటుంబాలకు భోగి & మకర సంక్రాంతి శుభాకాంక్షలు.',
    wishStudentEn: 'Safe travels and warm Sankranti wishes to you and your family.',
    wishStudentTe: 'సురక్షిత ప్రయాణం మరియు ఆనందకరమైన సంక్రాంతి శుభాకాంక్షలు.',
    groupShareTemplateEn:
      'Warm Bhogi & Makar Sankranti wishes from {{hostelName}} to all residents and their families.',
    groupShareTemplateTe:
      '{{hostelName}} తరపున విద్యార్థులందరికీ మరియు కుటుంబ సభ్యులకు భోగి & సంక్రాంతి శుభాకాంక్షలు.',
  },
  {
    id: 'republic_day',
    nameEn: 'Republic Day',
    nameTe: 'గణతంత్ర దినోత్సవం',
    icon: '🇮🇳',
    effectType: 'tricolor',
    accentColor: '#10B981',
    fixedMonthDayRanges: [{ start: '01-26', end: '01-26', peak: '01-26' }],
    wishOwnerEn: 'Warm Republic Day wishes from PGMantra.',
    wishOwnerTe: 'గణతంత్ర దినోత్సవ శుభాకాంక్షలు.',
    wishStudentEn: 'Happy Republic Day. Wishing you a focused and restful day.',
    wishStudentTe: 'గణతంత్ర దినోత్సవ శుభాకాంక్షలు.',
    groupShareTemplateEn:
      'Warm Republic Day wishes from {{hostelName}} to all residents.',
    groupShareTemplateTe:
      '{{hostelName}} విద్యార్థులందరికీ గణతంత్ర దినోత్సవ శుభాకాంక్షలు.',
  },
  {
    id: 'maha_shivaratri',
    nameEn: 'Maha Shivaratri',
    nameTe: 'మహా శివరాత్రి',
    icon: '🔱',
    effectType: 'sparkles',
    accentColor: '#38BDF8',
    explicitDateRanges: [
      { start: '2026-02-15', end: '2026-02-15', peak: '2026-02-15' },
      { start: '2027-03-06', end: '2027-03-06', peak: '2027-03-06' },
      { start: '2028-02-23', end: '2028-02-23', peak: '2028-02-23' },
    ],
    wishOwnerEn: 'Calm Maha Shivaratri wishes for your hostel today.',
    wishOwnerTe: 'మీ హాస్టల్ కుటుంబాలకు మహా శివరాత్రి శుభాకాంక్షలు.',
    wishStudentEn: 'Wishing you peace and clarity on Maha Shivaratri.',
    wishStudentTe: 'మహా శివరాత్రి శుభాకాంక్షలు.',
    groupShareTemplateEn:
      'Warm Maha Shivaratri wishes from {{hostelName}} to all residents.',
    groupShareTemplateTe:
      '{{hostelName}} విద్యార్థులందరికీ మహా శివరాత్రి శుభాకాంక్షలు.',
  },
  {
    id: 'holi',
    nameEn: 'Holi',
    nameTe: 'హోలీ',
    icon: '🎨',
    effectType: 'colors',
    accentColor: '#EC4899',
    explicitDateRanges: [
      { start: '2026-03-03', end: '2026-03-04', peak: '2026-03-04' },
      { start: '2027-03-21', end: '2027-03-22', peak: '2027-03-22' },
      { start: '2028-03-10', end: '2028-03-11', peak: '2028-03-11' },
    ],
    wishOwnerEn: 'Wishing a safe and cheerful Holi across your hostel.',
    wishOwnerTe: 'మీ హాస్టల్‌లో అందరికీ సురక్షితమైన హోలీ శుభాకాంక్షలు.',
    wishStudentEn: 'Safe and cheerful Holi wishes to you and your hostel friends.',
    wishStudentTe: 'స్నేహితులతో సురక్షితంగా హోలీ జరుపుకోండి.',
    groupShareTemplateEn:
      'Warm Holi wishes from {{hostelName}}. Celebrate safely and responsibly today.',
    groupShareTemplateTe:
      '{{hostelName}} తరపున అందరికీ హోలీ శుభాకాంక్షలు. సురక్షితంగా జరుపుకోండి.',
  },
  {
    id: 'ugadi',
    nameEn: 'Ugadi',
    nameTe: 'ఉగాది',
    icon: '🪷',
    effectType: 'petals',
    accentColor: '#10B981',
    explicitDateRanges: [
      { start: '2026-03-19', end: '2026-03-19', peak: '2026-03-19' },
      { start: '2027-04-07', end: '2027-04-07', peak: '2027-04-07' },
      { start: '2028-03-27', end: '2028-03-27', peak: '2028-03-27' },
    ],
    wishOwnerEn: 'Steady growth and good beginnings this Ugadi.',
    wishOwnerTe: 'శ్రీ ఉగాది శుభాకాంక్షలు — మీ హాస్టల్‌కు శుభం మరియు అభివృద్ధి.',
    wishStudentEn: 'Warm Ugadi wishes for a joyful new year ahead.',
    wishStudentTe: 'శ్రీ ఉగాది శుభాకాంక్షలు.',
    groupShareTemplateEn:
      'Happy Ugadi from {{hostelName}}. Wishing all residents good health and new beginnings.',
    groupShareTemplateTe:
      '{{hostelName}} విద్యార్థులందరికీ శ్రీ ఉగాది శుభాకాంక్షలు.',
  },
  {
    id: 'ramzan_eid',
    nameEn: 'Eid-ul-Fitr',
    nameTe: 'రంజాన్ ఈద్',
    icon: '🌙',
    effectType: 'crescent',
    accentColor: '#FBBF24',
    explicitDateRanges: [
      { start: '2026-03-20', end: '2026-03-21', peak: '2026-03-21' },
      { start: '2027-03-10', end: '2027-03-10', peak: '2027-03-10' },
      { start: '2028-02-26', end: '2028-02-26', peak: '2028-02-26' },
    ],
    wishOwnerEn: 'Eid Mubarak. Warm wishes to you and your residents.',
    wishOwnerTe: 'ఈద్ ముబారక్ — మీకు మరియు మీ హాస్టల్ విద్యార్థులకు రంజాన్ శుభాకాంక్షలు.',
    wishStudentEn: 'Eid Mubarak. Wishing you peace and warmth today.',
    wishStudentTe: 'ఈద్ ముబారక్ — రంజాన్ శుభాకాంక్షలు.',
    groupShareTemplateEn:
      'Eid Mubarak from {{hostelName}}. Warm wishes to all residents and families.',
    groupShareTemplateTe:
      '{{hostelName}} తరపున విద్యార్థులందరికీ రంజాన్ ఈద్ ముబారక్.',
  },
  {
    id: 'rama_navami',
    nameEn: 'Sri Rama Navami',
    nameTe: 'శ్రీరామ నవమి',
    icon: '🪷',
    effectType: 'petals',
    accentColor: '#F59E0B',
    explicitDateRanges: [
      { start: '2026-03-26', end: '2026-03-26', peak: '2026-03-26' },
      { start: '2027-04-15', end: '2027-04-15', peak: '2027-04-15' },
      { start: '2028-04-03', end: '2028-04-03', peak: '2028-04-03' },
    ],
    wishOwnerEn: 'Warm Sri Rama Navami wishes to your hostel.',
    wishOwnerTe: 'శ్రీరామ నవమి శుభాకాంక్షలు.',
    wishStudentEn: 'Warm Sri Rama Navami wishes for a peaceful day.',
    wishStudentTe: 'శ్రీరామ నవమి శుభాకాంక్షలు.',
    groupShareTemplateEn:
      'Warm Sri Rama Navami wishes from {{hostelName}} to all residents.',
    groupShareTemplateTe:
      '{{hostelName}} విద్యార్థులందరికీ శ్రీరామ నవమి శుభాకాంక్షలు.',
  },
  {
    id: 'bakrid',
    nameEn: 'Eid-ul-Adha',
    nameTe: 'బక్రీద్',
    icon: '🌙',
    effectType: 'crescent',
    accentColor: '#10B981',
    explicitDateRanges: [
      { start: '2026-05-28', end: '2026-05-28', peak: '2026-05-28' },
      { start: '2027-05-17', end: '2027-05-17', peak: '2027-05-17' },
      { start: '2028-05-05', end: '2028-05-05', peak: '2028-05-05' },
    ],
    wishOwnerEn: 'Eid-ul-Adha Mubarak to you and your hostel residents.',
    wishOwnerTe: 'బక్రీద్ శుభాకాంక్షలు.',
    wishStudentEn: 'Eid-ul-Adha Mubarak. Warm festive wishes.',
    wishStudentTe: 'బక్రీద్ శుభాకాంక్షలు.',
    groupShareTemplateEn:
      'Eid-ul-Adha Mubarak from {{hostelName}} to all residents and families.',
    groupShareTemplateTe:
      '{{hostelName}} విద్యార్థులందరికీ బక్రీద్ ముబారక్.',
  },
  {
    id: 'independence_day',
    nameEn: 'Independence Day',
    nameTe: 'స్వాతంత్ర్య దినోత్సవం',
    icon: '🇮🇳',
    effectType: 'tricolor',
    accentColor: '#10B981',
    fixedMonthDayRanges: [{ start: '08-15', end: '08-15', peak: '08-15' }],
    wishOwnerEn: 'Happy Independence Day from PGMantra.',
    wishOwnerTe: 'స్వాతంత్ర్య దినోత్సవ శుభాకాంక్షలు.',
    wishStudentEn: 'Happy Independence Day. Warm wishes today.',
    wishStudentTe: 'స్వాతంత్ర్య దినోత్సవ శుభాకాంక్షలు.',
    groupShareTemplateEn:
      'Warm Independence Day wishes from {{hostelName}} to all residents.',
    groupShareTemplateTe:
      '{{hostelName}} విద్యార్థులందరికీ స్వాతంత్ర్య దినోత్సవ శుభాకాంక్షలు.',
  },
  {
    id: 'raksha_bandhan',
    nameEn: 'Raksha Bandhan',
    nameTe: 'రక్షా బంధన్',
    icon: '🧵',
    effectType: 'petals',
    accentColor: '#EC4899',
    explicitDateRanges: [
      { start: '2026-08-28', end: '2026-08-28', peak: '2026-08-28' },
      { start: '2027-08-17', end: '2027-08-17', peak: '2027-08-17' },
      { start: '2028-08-05', end: '2028-08-05', peak: '2028-08-05' },
    ],
    wishOwnerEn: 'Warm Raksha Bandhan wishes to your hostel community.',
    wishOwnerTe: 'రక్షా బంధన్ శుభాకాంక్షలు.',
    wishStudentEn: 'Warm Raksha Bandhan wishes to you and your family.',
    wishStudentTe: 'రక్షా బంధన్ శుభాకాంక్షలు.',
    groupShareTemplateEn:
      'Happy Raksha Bandhan from {{hostelName}} to all residents and families.',
    groupShareTemplateTe:
      '{{hostelName}} విద్యార్థులందరికీ రాఖీ పౌర్ణమి శుభాకాంక్షలు.',
  },
  {
    id: 'ganesh_chaturthi',
    nameEn: 'Vinayaka Chavithi',
    nameTe: 'వినాయక చవితి',
    icon: '🪷',
    effectType: 'petals',
    accentColor: '#F59E0B',
    explicitDateRanges: [
      { start: '2026-09-14', end: '2026-09-14', peak: '2026-09-14' },
      { start: '2027-09-04', end: '2027-09-04', peak: '2027-09-04' },
      { start: '2028-08-23', end: '2028-08-23', peak: '2028-08-23' },
    ],
    wishOwnerEn: 'Smooth operations and prosperity this Vinayaka Chavithi.',
    wishOwnerTe: 'వినాయక చవితి శుభాకాంక్షలు — మీ హాస్టల్ ఎల్లప్పుడూ అభివృద్ధి చెందాలని కోరుకుంటున్నాము.',
    wishStudentEn: 'Warm Vinayaka Chavithi wishes for wisdom and focus.',
    wishStudentTe: 'వినాయక చవితి శుభాకాంక్షలు.',
    groupShareTemplateEn:
      'Happy Vinayaka Chavithi from {{hostelName}}. Wishing all residents health and success.',
    groupShareTemplateTe:
      '{{hostelName}} విద్యార్థులందరికీ వినాయక చవితి శుభాకాంక్షలు.',
  },
  {
    id: 'dussehra',
    nameEn: 'Dussehra',
    nameTe: 'దసరా',
    icon: '🏹',
    effectType: 'petals',
    accentColor: '#F97316',
    explicitDateRanges: [
      { start: '2026-10-20', end: '2026-10-20', peak: '2026-10-20' },
      { start: '2027-10-09', end: '2027-10-09', peak: '2027-10-09' },
      { start: '2028-09-27', end: '2028-09-27', peak: '2028-09-27' },
    ],
    wishOwnerEn: 'Warm Vijayadashami wishes for steady progress across your hostel.',
    wishOwnerTe: 'దసరా (విజయదశమి) శుభాకాంక్షలు.',
    wishStudentEn: 'Warm Dussehra wishes for success in your studies and work.',
    wishStudentTe: 'దసరా శుభాకాంక్షలు.',
    groupShareTemplateEn:
      'Happy Dussehra (Vijayadashami) from {{hostelName}} to all residents.',
    groupShareTemplateTe:
      '{{hostelName}} విద్యార్థులందరికీ విజయదశమి శుభాకాంక్షలు.',
  },
  {
    id: 'diwali',
    nameEn: 'Diwali',
    nameTe: 'దీపావళి',
    icon: '🪔',
    effectType: 'diyas',
    accentColor: '#F59E0B',
    explicitDateRanges: [
      { start: '2026-11-06', end: '2026-11-09', peak: '2026-11-08' },
      { start: '2027-10-27', end: '2027-10-30', peak: '2027-10-29' },
      { start: '2028-10-15', end: '2028-10-18', peak: '2028-10-17' },
    ],
    wishOwnerEn: 'Bright and peaceful Diwali wishes for your hostel.',
    wishOwnerTe: 'మీ హాస్టల్ కుటుంబాలకు వెలుగుల దీపావళి శుభాకాంక్షలు.',
    wishStudentEn: 'Happy Diwali. Wishing you a safe and bright celebration.',
    wishStudentTe: 'దీపావళి శుభాకాంక్షలు — సురక్షితంగా జరుపుకోండి.',
    groupShareTemplateEn:
      'Happy Diwali from {{hostelName}}. Wishing all residents a bright, safe, and peaceful festival.',
    groupShareTemplateTe:
      '{{hostelName}} విద్యార్థులందరికీ దీపావళి శుభాకాంక్షలు — సురక్షితంగా జరుపుకోండి.',
  },
  {
    id: 'christmas',
    nameEn: 'Christmas',
    nameTe: 'క్రిస్మస్',
    icon: '🎄',
    effectType: 'snow',
    accentColor: '#10B981',
    fixedMonthDayRanges: [{ start: '12-24', end: '12-26', peak: '12-25' }],
    wishOwnerEn: 'Warm Christmas wishes for you and your residents.',
    wishOwnerTe: 'మెర్రీ క్రిస్మస్ శుభాకాంక్షలు.',
    wishStudentEn: 'Merry Christmas. Wishing you warmth and rest this season.',
    wishStudentTe: 'మెర్రీ క్రిస్మస్ శుభాకాంక్షలు.',
    groupShareTemplateEn:
      'Merry Christmas from {{hostelName}} to all residents and families.',
    groupShareTemplateTe:
      '{{hostelName}} విద్యార్థులందరికీ క్రిస్మస్ శుభాకాంక్షలు.',
  },
];

export const FESTIVAL_THEMES_DISABLED_KEY = 'pgmantra_festival_themes_disabled';

export function getIstDateParts(now: Date = new Date()): {
  ymd: string;
  year: number;
  monthDay: string;
  dayOfMonth: number;
} {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const ymd = ist.toISOString().slice(0, 10);
  const year = Number(ymd.slice(0, 4));
  const monthDay = ymd.slice(5, 10);
  const dayOfMonth = Number(ymd.slice(8, 10));
  return { ymd, year, monthDay, dayOfMonth };
}

function interpolateFestivalText(
  text: string,
  vars: { year: number; hostelName?: string }
): string {
  return text
    .replace(/\{\{year\}\}/g, String(vars.year))
    .replace(/\{\{hostelName\}\}/g, vars.hostelName?.trim() || 'our hostel');
}

function matchFestivalRange(
  festival: FestivalDefinition,
  istYmd: string,
  monthDay: string
): { matched: boolean; isPeakDay: boolean } {
  if (festival.explicitDateRanges) {
    for (const range of festival.explicitDateRanges) {
      if (istYmd >= range.start && istYmd <= range.end) {
        const isPeak = range.peak ? istYmd <= range.peak : true;
        return { matched: true, isPeakDay: isPeak };
      }
    }
  }
  if (festival.fixedMonthDayRanges) {
    for (const range of festival.fixedMonthDayRanges) {
      if (monthDay >= range.start && monthDay <= range.end) {
        const isPeak = range.peak ? monthDay <= range.peak : true;
        return { matched: true, isPeakDay: isPeak };
      }
    }
  }
  return { matched: false, isPeakDay: false };
}

export function resolveActiveFestival(options?: {
  now?: Date;
  search?: string;
  allowPreview?: boolean;
}): ResolvedFestival | null {
  const now = options?.now ?? new Date();
  const { ymd, year, monthDay } = getIstDateParts(now);

  const searchStr =
    options?.search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const allowPreview = options?.allowPreview ?? true;

  let matched: FestivalDefinition | undefined;
  let isPreview = false;
  let isPeakDay = true;

  if (allowPreview && searchStr) {
    const params = new URLSearchParams(searchStr);
    const previewId = params.get('previewFestival')?.trim().toLowerCase();
    if (previewId) {
      matched = FESTIVALS.find((f) => f.id === previewId);
      if (matched) {
        isPreview = true;
        isPeakDay = true;
      }
    }
  }

  if (!matched) {
    for (const fest of FESTIVALS) {
      const m = matchFestivalRange(fest, ymd, monthDay);
      if (m.matched) {
        matched = fest;
        isPeakDay = m.isPeakDay;
        break;
      }
    }
  }

  if (!matched) return null;

  return {
    ...matched,
    year,
    istYmd: ymd,
    isPreview,
    isPeakDay,
    displayNameEn: matched.nameEn,
    displayNameTe: matched.nameTe,
    resolvedWishOwnerEn: interpolateFestivalText(matched.wishOwnerEn, { year }),
    resolvedWishOwnerTe: interpolateFestivalText(matched.wishOwnerTe, { year }),
    resolvedWishStudentEn: interpolateFestivalText(matched.wishStudentEn, { year }),
    resolvedWishStudentTe: interpolateFestivalText(matched.wishStudentTe, { year }),
    quietLabelEn: `${year} · ${matched.nameEn}`,
    quietLabelTe: `${year} · ${matched.nameTe}`,
  };
}

export function isFestivalThemesEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(FESTIVAL_THEMES_DISABLED_KEY) !== 'true';
  } catch {
    return true;
  }
}

export function setFestivalThemesEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (enabled) {
      window.localStorage.removeItem(FESTIVAL_THEMES_DISABLED_KEY);
    } else {
      window.localStorage.setItem(FESTIVAL_THEMES_DISABLED_KEY, 'true');
    }
    window.dispatchEvent(new CustomEvent('pgmantra:festival-visibility-changed'));
  } catch {
    // ignore storage errors
  }
}

export function getFestivalDismissKey(festivalId: string, year: number): string {
  return `dismissed_festival_${festivalId}_${year}`;
}

export function isFestivalDismissed(festivalId: string, year: number): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (!isFestivalThemesEnabled()) {
      return true;
    }
    return window.localStorage.getItem(getFestivalDismissKey(festivalId, year)) === '1';
  } catch {
    return false;
  }
}

export function dismissFestival(festivalId: string, year: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getFestivalDismissKey(festivalId, year), '1');
    window.dispatchEvent(new CustomEvent('pgmantra:festival-visibility-changed'));
  } catch {
    // ignore storage restriction
  }
}

export function buildFestivalGroupWhatsappUrl(params: {
  festival: ResolvedFestival;
  hostelName?: string | null;
  language: 'en' | 'te';
}): string {
  const template =
    params.language === 'te'
      ? params.festival.groupShareTemplateTe
      : params.festival.groupShareTemplateEn;
  const text = interpolateFestivalText(template, {
    year: params.festival.year,
    hostelName: params.hostelName?.trim() || 'Our Hostel',
  });
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
