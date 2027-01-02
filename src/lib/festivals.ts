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
  fixedMonthDayRanges?: Array<{ start: string; end: string }>;
  /** Inclusive YYYY-MM-DD ranges for lunar/movable festivals (2026-2028) */
  explicitDateRanges?: Array<{ start: string; end: string }>;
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
  displayNameEn: string;
  displayNameTe: string;
  resolvedWishOwnerEn: string;
  resolvedWishOwnerTe: string;
  resolvedWishStudentEn: string;
  resolvedWishStudentTe: string;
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
    fixedMonthDayRanges: [{ start: '01-01', end: '01-02' }],
    wishOwnerEn: 'Happy New Year {{year}}! Wishing your hostel full beds and smooth collections.',
    wishOwnerTe: 'నూతన సంవత్సర శుభాకాంక్షలు {{year}}! మీ హాస్టల్ ఎల్లప్పుడూ సంతోషంగా, విజయవంతంగా ఉండాలని కోరుకుంటున్నాము.',
    wishStudentEn: 'Happy New Year {{year}}! Wishing you a great year ahead at your hostel.',
    wishStudentTe: 'నూతన సంవత్సర శుభాకాంక్షలు {{year}}! ఈ కొత్త ఏడాది మీకు ఆనందాన్ని, విజయాన్ని అందించాలని కోరుకుంటున్నాము.',
    groupShareTemplateEn:
      '✨ *Happy New Year {{year}}!* ✨\nWishing all residents of *{{hostelName}}* a wonderful, healthy, and successful year ahead!',
    groupShareTemplateTe:
      '✨ *నూతన సంవత్సర శుభాకాంక్షలు {{year}}!* ✨\n*{{hostelName}}* లో ఉంటున్న విద్యార్థులందరికీ కొత్త సంవత్సరం ఆనందం మరియు విజయాన్ని తీసుకురావాలని కోరుకుంటున్నాము!',
  },
  {
    id: 'sankranti',
    nameEn: 'Bhogi & Makar Sankranti',
    nameTe: 'భోగి & మకర సంక్రాంతి',
    icon: '🪁',
    effectType: 'kites',
    accentColor: '#F59E0B',
    fixedMonthDayRanges: [{ start: '01-13', end: '01-15' }],
    wishOwnerEn: 'Happy Bhogi & Makar Sankranti! Warm festive wishes to you and your residents.',
    wishOwnerTe: 'భోగి & మకర సంక్రాంతి శుభాకాంక్షలు! మీకు మరియు మీ హాస్టల్ విద్యార్థులకు పండుగ శుభాకాంక్షలు.',
    wishStudentEn: 'Happy Bhogi & Makar Sankranti! Safe travels and joyful celebrations.',
    wishStudentTe: 'భోగి & మకర సంక్రాంతి శుభాకాంక్షలు! ఆనందంగా, సురక్షితంగా పండుగ జరుపుకోండి.',
    groupShareTemplateEn:
      '🪁 *Happy Bhogi & Makar Sankranti!* 🌾\nWarm harvest wishes from *{{hostelName}}* to all residents and families!',
    groupShareTemplateTe:
      '🪁 *భోగి, మకర సంక్రాంతి & కనుమ శుభాకాంక్షలు!* 🌾\n*{{hostelName}}* విద్యార్థులందరికీ మరియు కుటుంబ సభ్యులకు శుభాకాంక్షలు!',
  },
  {
    id: 'republic_day',
    nameEn: 'Republic Day',
    nameTe: 'గణతంత్ర దినోత్సవం',
    icon: '🇮🇳',
    effectType: 'tricolor',
    accentColor: '#F97316',
    fixedMonthDayRanges: [{ start: '01-26', end: '01-26' }],
    wishOwnerEn: 'Happy Republic Day! Proudly supporting hostels across India.',
    wishOwnerTe: 'గణతంత్ర దినోత్సవ శుభాకాంక్షలు! భారత్ అంతటా హాస్టళ్లకు స్మార్ట్ సేవలు.',
    wishStudentEn: 'Happy Republic Day! Wishing every resident pride and unity today.',
    wishStudentTe: 'గణతంత్ర దినోత్సవ శుభాకాంక్షలు!',
    groupShareTemplateEn:
      '🇮🇳 *Happy Republic Day!* \nWarm wishes from *{{hostelName}}* to all our residents. Jai Hind!',
    groupShareTemplateTe:
      '🇮🇳 *గణతంత్ర దినోత్సవ శుభాకాంక్షలు!* \n*{{hostelName}}* విద్యార్థులందరికీ శుభాకాంక్షలు. జై హింద్!',
  },
  {
    id: 'maha_shivaratri',
    nameEn: 'Maha Shivaratri',
    nameTe: 'మహా శివరాత్రి',
    icon: '🔱',
    effectType: 'sparkles',
    accentColor: '#38BDF8',
    explicitDateRanges: [
      { start: '2026-02-15', end: '2026-02-15' },
      { start: '2027-03-06', end: '2027-03-06' },
      { start: '2028-02-23', end: '2028-02-23' },
    ],
    wishOwnerEn: 'Happy Maha Shivaratri! Wishing peace and prosperity to your hostel.',
    wishOwnerTe: 'మహా శివరాత్రి శుభాకాంక్షలు! మీకు మరియు మీ హాస్టల్ కుటుంబాలకు శుభం కలగాలని కోరుకుంటున్నాము.',
    wishStudentEn: 'Happy Maha Shivaratri! Wishing you calm, strength, and peace.',
    wishStudentTe: 'మహా శివరాత్రి శుభాకాంక్షలు!',
    groupShareTemplateEn:
      '🔱 *Happy Maha Shivaratri!* \nWishing peace, health, and blessings to all residents of *{{hostelName}}*.',
    groupShareTemplateTe:
      '🔱 *మహా శివరాత్రి శుభాకాంక్షలు!* \n*{{hostelName}}* విద్యార్థులందరికీ పరమశివుని ఆశీస్సులు ఉండాలని కోరుకుంటున్నాము.',
  },
  {
    id: 'holi',
    nameEn: 'Holi',
    nameTe: 'హోలీ',
    icon: '🎨',
    effectType: 'colors',
    accentColor: '#EC4899',
    explicitDateRanges: [
      { start: '2026-03-03', end: '2026-03-04' },
      { start: '2027-03-21', end: '2027-03-22' },
      { start: '2028-03-10', end: '2028-03-11' },
    ],
    wishOwnerEn: 'Happy Holi! Wishing vibrant joy and harmony across your hostel.',
    wishOwnerTe: 'హోలీ శుభాకాంక్షలు! మీ హాస్టల్ అంతా రంగులతో, ఆనందంతో నిండాలని కోరుకుంటున్నాము.',
    wishStudentEn: 'Happy Holi! Celebrate safely and brightly with your hostel friends.',
    wishStudentTe: 'హోలీ శుభాకాంక్షలు! స్నేహితులతో సురక్షితంగా, ఆనందంగా జరుపుకోండి.',
    groupShareTemplateEn:
      '🎨 *Happy Holi!* ✨\nWishing all residents of *{{hostelName}}* a colorful, safe, and joyful Holi!',
    groupShareTemplateTe:
      '🎨 *హోలీ పండుగ శుభాకాంక్షలు!* ✨\n*{{hostelName}}* విద్యార్థులందరికీ రంగుల హోలీ శుభాకాంక్షలు — సురక్షితంగా జరుపుకోండి!',
  },
  {
    id: 'ugadi',
    nameEn: 'Ugadi',
    nameTe: 'ఉగాది',
    icon: '🪷',
    effectType: 'petals',
    accentColor: '#10B981',
    explicitDateRanges: [
      { start: '2026-03-19', end: '2026-03-19' },
      { start: '2027-04-07', end: '2027-04-07' },
      { start: '2028-03-27', end: '2028-03-27' },
    ],
    wishOwnerEn: 'Happy Ugadi! Wishing fresh beginnings and growth for your hostel.',
    wishOwnerTe: 'ఉగాది శుభాకాంక్షలు! ఈ తెలుగు నూతన సంవత్సరం మీ హాస్టల్ కు శుభం, అభివృద్ధిని తేవాలని కోరుకుంటున్నాము.',
    wishStudentEn: 'Happy Ugadi! Wishing you joy and success in this new Telugu year.',
    wishStudentTe: 'ఉగాది శుభాకాంక్షలు! మీ అందరికీ నూతన తెలుగు సంవత్సర శుభాకాంక్షలు.',
    groupShareTemplateEn:
      '🪷 *Happy Ugadi!* 🌿\nWishing all residents of *{{hostelName}}* prosperity, good health, and new beginnings!',
    groupShareTemplateTe:
      '🪷 *శ్రీ ఉగాది శుభాకాంక్షలు!* 🌿\n*{{hostelName}}* విద్యార్థులందరికీ నూతన సంవత్సరం సుఖసంతోషాలను ఇవ్వాలని కోరుకుంటున్నాము!',
  },
  {
    id: 'ramzan_eid',
    nameEn: 'Eid-ul-Fitr (Ramzan)',
    nameTe: 'రంజాన్ (ఈద్-ఉల్-ఫితర్)',
    icon: '🌙',
    effectType: 'crescent',
    accentColor: '#FBBF24',
    explicitDateRanges: [
      { start: '2026-03-20', end: '2026-03-21' },
      { start: '2027-03-10', end: '2027-03-10' },
      { start: '2028-02-26', end: '2028-02-26' },
    ],
    wishOwnerEn: 'Eid Mubarak! Wishing warmth, peace, and happiness to you and your residents.',
    wishOwnerTe: 'ఈద్ ముబారక్! మీకు మరియు మీ హాస్టల్ విద్యార్థులకు రంజాన్ శుభాకాంక్షలు.',
    wishStudentEn: 'Eid Mubarak! Wishing you and your family peace and joyful celebrations.',
    wishStudentTe: 'ఈద్ ముబారక్! రంజాన్ శుభాకాంక్షలు.',
    groupShareTemplateEn:
      '🌙 *Eid Mubarak!* ✨\nWarm Ramzan Eid wishes from *{{hostelName}}* to every resident and family!',
    groupShareTemplateTe:
      '🌙 *ఈద్ ముబారక్!* ✨\n*{{hostelName}}* విద్యార్థులందరికీ మరియు కుటుంబాలకు రంజాన్ పండుగ శుభాకాంక్షలు!',
  },
  {
    id: 'rama_navami',
    nameEn: 'Sri Rama Navami',
    nameTe: 'శ్రీరామ నవమి',
    icon: '🏹',
    effectType: 'petals',
    accentColor: '#F59E0B',
    explicitDateRanges: [
      { start: '2026-03-26', end: '2026-03-26' },
      { start: '2027-04-15', end: '2027-04-15' },
      { start: '2028-04-03', end: '2028-04-03' },
    ],
    wishOwnerEn: 'Happy Sri Rama Navami! Wishing peace and blessings to your hostel.',
    wishOwnerTe: 'శ్రీరామ నవమి శుభాకాంక్షలు! ఆ శ్రీరాముని ఆశీస్సులు మీ హాస్టల్ పై ఉండాలని కోరుకుంటున్నాము.',
    wishStudentEn: 'Happy Sri Rama Navami! Warm festive wishes to you today.',
    wishStudentTe: 'శ్రీరామ నవమి శుభాకాంక్షలు!',
    groupShareTemplateEn:
      '🪷 *Happy Sri Rama Navami!* \nWarm festive wishes to all residents of *{{hostelName}}*.',
    groupShareTemplateTe:
      '🪷 *శ్రీరామ నవమి శుభాకాంక్షలు!* \n*{{hostelName}}* విద్యార్థులందరికీ పండుగ శుభాకాంక్షలు.',
  },
  {
    id: 'bakrid',
    nameEn: 'Eid-ul-Adha (Bakrid)',
    nameTe: 'బక్రీద్ (ఈద్-ఉల్-అధా)',
    icon: '🌙',
    effectType: 'crescent',
    accentColor: '#10B981',
    explicitDateRanges: [
      { start: '2026-05-28', end: '2026-05-28' },
      { start: '2027-05-17', end: '2027-05-17' },
      { start: '2028-05-05', end: '2028-05-05' },
    ],
    wishOwnerEn: 'Eid-ul-Adha Mubarak! Wishing harmony and blessings to your hostel.',
    wishOwnerTe: 'బక్రీద్ ముబారక్! మీకు మరియు మీ హాస్టల్ విద్యార్థులకు శుభాకాంక్షలు.',
    wishStudentEn: 'Eid-ul-Adha Mubarak! Wishing you peace and joyful celebrations.',
    wishStudentTe: 'బక్రీద్ శుభాకాంక్షలు!',
    groupShareTemplateEn:
      '🌙 *Eid-ul-Adha Mubarak!* \nWarm Bakrid wishes from *{{hostelName}}* to all residents and families.',
    groupShareTemplateTe:
      '🌙 *బక్రీద్ ముబారక్!* \n*{{hostelName}}* విద్యార్థులందరికీ బక్రీద్ పండుగ శుభాకాంక్షలు.',
  },
  {
    id: 'independence_day',
    nameEn: 'Independence Day',
    nameTe: 'స్వాతంత్ర్య దినోత్సవం',
    icon: '🇮🇳',
    effectType: 'tricolor',
    accentColor: '#10B981',
    fixedMonthDayRanges: [{ start: '08-15', end: '08-15' }],
    wishOwnerEn: 'Happy Independence Day! Celebrating the spirit of freedom and progress.',
    wishOwnerTe: 'స్వాతంత్ర్య దినోత్సవ శుభాకాంక్షలు!',
    wishStudentEn: 'Happy Independence Day! Wishing you pride, unity, and success.',
    wishStudentTe: 'స్వాతంత్ర్య దినోత్సవ శుభాకాంక్షలు!',
    groupShareTemplateEn:
      '🇮🇳 *Happy Independence Day!* \nWarm wishes from *{{hostelName}}* to all our residents. Jai Hind!',
    groupShareTemplateTe:
      '🇮🇳 *స్వాతంత్ర్య దినోత్సవ శుభాకాంక్షలు!* \n*{{hostelName}}* విద్యార్థులందరికీ శుభాకాంక్షలు. జై హింద్!',
  },
  {
    id: 'raksha_bandhan',
    nameEn: 'Raksha Bandhan',
    nameTe: 'రక్షా బంధన్',
    icon: '🧵',
    effectType: 'petals',
    accentColor: '#EC4899',
    explicitDateRanges: [
      { start: '2026-08-28', end: '2026-08-28' },
      { start: '2027-08-17', end: '2027-08-17' },
      { start: '2028-08-05', end: '2028-08-05' },
    ],
    wishOwnerEn: 'Happy Raksha Bandhan! Warm wishes to you and your hostel community.',
    wishOwnerTe: 'రక్షా బంధన్ శుభాకాంక్షలు!',
    wishStudentEn: 'Happy Raksha Bandhan! Warm wishes to you and your family.',
    wishStudentTe: 'రక్షా బంధన్ శుభాకాంక్షలు!',
    groupShareTemplateEn:
      '🧵 *Happy Raksha Bandhan!* \nWarm wishes from *{{hostelName}}* to all our residents and families!',
    groupShareTemplateTe:
      '🧵 *రక్షా బంధన్ శుభాకాంక్షలు!* \n*{{hostelName}}* విద్యార్థులందరికీ రాఖీ పౌర్ణమి శుభాకాంక్షలు!',
  },
  {
    id: 'ganesh_chaturthi',
    nameEn: 'Vinayaka Chavithi',
    nameTe: 'వినాయక చవితి',
    icon: '🪷',
    effectType: 'petals',
    accentColor: '#F59E0B',
    explicitDateRanges: [
      { start: '2026-09-14', end: '2026-09-14' },
      { start: '2027-09-04', end: '2027-09-04' },
      { start: '2028-08-23', end: '2028-08-23' },
    ],
    wishOwnerEn: 'Happy Vinayaka Chavithi! Wishing prosperity and smooth operations.',
    wishOwnerTe: 'వినాయక చవితి శుభాకాంక్షలు! ఆ గణనాథుని ఆశీస్సులతో మీ హాస్టల్ ఎల్లప్పుడూ అభివృద్ధి చెందాలని కోరుకుంటున్నాము.',
    wishStudentEn: 'Happy Vinayaka Chavithi! Wishing wisdom, joy, and success.',
    wishStudentTe: 'వినాయక చవితి శుభాకాంక్షలు!',
    groupShareTemplateEn:
      '🪷 *Happy Vinayaka Chavithi!* 🙏\nMay Lord Ganesha bless all residents of *{{hostelName}}* with wisdom, health, and success!',
    groupShareTemplateTe:
      '🪷 *వినాయక చవితి శుభాకాంక్షలు!* 🙏\n*{{hostelName}}* విద్యార్థులందరికీ విఘ్నేశ్వరుని ఆశీస్సులు ఉండాలని కోరుకుంటున్నాము!',
  },
  {
    id: 'dussehra',
    nameEn: 'Dussehra',
    nameTe: 'దసరా (విజయదశమి)',
    icon: '🏹',
    effectType: 'petals',
    accentColor: '#F97316',
    explicitDateRanges: [
      { start: '2026-10-20', end: '2026-10-20' },
      { start: '2027-10-09', end: '2027-10-09' },
      { start: '2028-09-27', end: '2028-09-27' },
    ],
    wishOwnerEn: 'Happy Dussehra! Wishing victory, growth, and peace to your hostel.',
    wishOwnerTe: 'దసరా (విజయదశమి) శుభాకాంక్షలు! మీ హాస్టల్ కు ప్రతి పనిలోనూ విజయం కలగాలని కోరుకుంటున్నాము.',
    wishStudentEn: 'Happy Dussehra! Wishing you success in your studies and career.',
    wishStudentTe: 'దసరా (విజయదశమి) శుభాకాంక్షలు!',
    groupShareTemplateEn:
      '🏹 *Happy Dussehra (Vijayadashami)!* 🌿\nWishing every resident at *{{hostelName}}* victory and joy!',
    groupShareTemplateTe:
      '🏹 *దసరా (విజయదశమి) శుభాకాంక్షలు!* 🌿\n*{{hostelName}}* విద్యార్థులందరికీ శుభాకాంక్షలు!',
  },
  {
    id: 'diwali',
    nameEn: 'Diwali',
    nameTe: 'దీపావళి',
    icon: '🪔',
    effectType: 'diyas',
    accentColor: '#F59E0B',
    explicitDateRanges: [
      { start: '2026-11-06', end: '2026-11-08' },
      { start: '2027-10-27', end: '2027-10-29' },
      { start: '2028-10-15', end: '2028-10-17' },
    ],
    wishOwnerEn: 'Happy Diwali! Wishing light, prosperity, and joy across your hostel.',
    wishOwnerTe: 'దీపావళి శుభాకాంక్షలు! మీకు మరియు మీ హాస్టల్ కుటుంబాలకు వెలుగుల దీపావళి శుభాకాంక్షలు.',
    wishStudentEn: 'Happy Diwali! Celebrate safely and brightly with warm wishes.',
    wishStudentTe: 'దీపావళి శుభాకాంక్షలు! సురక్షితంగా, ఆనందంగా జరుపుకోండి.',
    groupShareTemplateEn:
      '🪔 *Happy Diwali!* ✨\nWishing all residents of *{{hostelName}}* a bright, safe, and prosperous Festival of Lights!',
    groupShareTemplateTe:
      '🪔 *దీపావళి శుభాకాంక్షలు!* ✨\n*{{hostelName}}* విద్యార్థులందరికీ వెలుగుల దీపావళి శుభాకాంక్షలు — సురక్షితంగా జరుపుకోండి!',
  },
  {
    id: 'christmas',
    nameEn: 'Christmas',
    nameTe: 'క్రిస్మస్',
    icon: '🎄',
    effectType: 'snow',
    accentColor: '#10B981',
    fixedMonthDayRanges: [{ start: '12-24', end: '12-25' }],
    wishOwnerEn: 'Merry Christmas! Warm holiday wishes to you and your residents.',
    wishOwnerTe: 'మెర్రీ క్రిస్మస్ శుభాకాంక్షలు! మీకు మరియు మీ హాస్టల్ విద్యార్థులకు శుభం కలగాలని కోరుకుంటున్నాము.',
    wishStudentEn: 'Merry Christmas! Wishing you peace, warmth, and joy this season.',
    wishStudentTe: 'మెర్రీ క్రిస్మస్ శుభాకాంక్షలు!',
    groupShareTemplateEn:
      '🎄 *Merry Christmas!* ✨\nWarm holiday wishes from *{{hostelName}}* to all residents and families!',
    groupShareTemplateTe:
      '🎄 *మెర్రీ క్రిస్మస్ శుభాకాంక్షలు!* ✨\n*{{hostelName}}* విద్యార్థులందరికీ క్రిస్మస్ శుభాకాంక్షలు!',
  },
];

export const FESTIVAL_THEMES_DISABLED_KEY = 'pgmantra_festival_themes_disabled';

export function getIstDateParts(now: Date = new Date()): {
  ymd: string;
  year: number;
  monthDay: string;
} {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const ymd = ist.toISOString().slice(0, 10);
  const year = Number(ymd.slice(0, 4));
  const monthDay = ymd.slice(5, 10);
  return { ymd, year, monthDay };
}

function interpolateFestivalText(
  text: string,
  vars: { year: number; hostelName?: string }
): string {
  return text
    .replace(/\{\{year\}\}/g, String(vars.year))
    .replace(/\{\{hostelName\}\}/g, vars.hostelName?.trim() || 'our hostel');
}

function matchesFestivalDate(
  festival: FestivalDefinition,
  istYmd: string,
  monthDay: string
): boolean {
  if (
    festival.explicitDateRanges?.some(
      (range) => istYmd >= range.start && istYmd <= range.end
    )
  ) {
    return true;
  }
  if (
    festival.fixedMonthDayRanges?.some(
      (range) => monthDay >= range.start && monthDay <= range.end
    )
  ) {
    return true;
  }
  return false;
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
  const allowPreview =
    options?.allowPreview ??
    Boolean(typeof import.meta !== 'undefined' && import.meta.env?.DEV);

  let matched: FestivalDefinition | undefined;
  let isPreview = false;

  if (allowPreview && searchStr) {
    const params = new URLSearchParams(searchStr);
    const previewId = params.get('previewFestival')?.trim().toLowerCase();
    if (previewId) {
      matched = FESTIVALS.find((f) => f.id === previewId);
      if (matched) isPreview = true;
    }
  }

  if (!matched) {
    matched = FESTIVALS.find((f) => matchesFestivalDate(f, ymd, monthDay));
  }

  if (!matched) return null;

  return {
    ...matched,
    year,
    istYmd: ymd,
    isPreview,
    displayNameEn: matched.nameEn,
    displayNameTe: matched.nameTe,
    resolvedWishOwnerEn: interpolateFestivalText(matched.wishOwnerEn, { year }),
    resolvedWishOwnerTe: interpolateFestivalText(matched.wishOwnerTe, { year }),
    resolvedWishStudentEn: interpolateFestivalText(matched.wishStudentEn, { year }),
    resolvedWishStudentTe: interpolateFestivalText(matched.wishStudentTe, { year }),
  };
}

export function getFestivalDismissKey(festivalId: string, year: number): string {
  return `dismissed_festival_${festivalId}_${year}`;
}

export function isFestivalDismissed(festivalId: string, year: number): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.localStorage.getItem(FESTIVAL_THEMES_DISABLED_KEY) === 'true') {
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
