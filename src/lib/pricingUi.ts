import type {
  CreatePricingDraftPayload,
  PricingOffer,
  PricingPreviewDraftPayload,
  PricingVersionDetails,
  PricingVersionHistoryItem,
  UpdatePricingDraftPayload,
} from './types/pricing.ts';

export const PG_INT4_MAX = 2_147_483_647;
export const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
export const VERSION_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
export const PRICING_EFFECTIVE_DATE_TIMEZONE = 'Asia/Kolkata';

const rupeeWholeFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const kolkataIsoDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: PRICING_EFFECTIVE_DATE_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export type ParseIntegerResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

export interface PricingDraftFormValues {
  versionId: string;
  offer: PricingOffer;
  effectiveFrom: string;
  firstPropertyMonthlyRupees: string;
  additionalPropertyMonthlyRupees: string;
  perBedMonthlyRupees: string;
  minimumMonthlyRupees: string;
  annualDiscountPercent: string;
  trialDurationDays: string;
  priceLockMonths: string;
  whatsappUtilityPerMessageRupees: string;
  whatsappMarketingPerMessageRupees: string;
  emailFreePerBedPerMonth: string;
  inAppPerMessagePaise: 0;
}

export type PricingDraftFieldKey = keyof PricingDraftFormValues;
export type EditableDraftStringFieldKey = Exclude<
  PricingDraftFieldKey,
  'versionId' | 'offer' | 'inAppPerMessagePaise'
>;

export interface PricingDraftValidationResult {
  valid: boolean;
  errors: Partial<Record<PricingDraftFieldKey, string>>;
  payload?: CreatePricingDraftPayload;
}

export interface ConflictResolutionResult {
  mergedForm: PricingDraftFormValues;
  newBaseline: PricingDraftFormValues;
  latestRevision: number;
  preservedFields: EditableDraftStringFieldKey[];
  conflictingFields: EditableDraftStringFieldKey[];
}

export interface SafeRetirementGuidance {
  likelySafe: boolean | null;
  reason:
    | 'NOT_PUBLISHED'
    | 'SOLE_EFFECTIVE'
    | 'FALLBACK_TO_OLDER'
    | 'FUTURE_EFFECTIVE'
    | 'SUPERSEDED_HISTORICAL'
    | 'INSUFFICIENT_CONTEXT';
  message: string;
  asOfDate: string;
}

export function getKolkataTodayIsoDate(now: Date = new Date()): string {
  return kolkataIsoDateFormatter.format(now);
}

export function isValidIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Formats integer paise to INR using exact integer/BigInt division (no float rounding).
 * Examples: 18 -> "₹0.18", 135 -> "₹1.35", 9900 -> "₹99", 9950 -> "₹99.50".
 */
export function formatPaiseToINR(paise: number): string {
  if (!Number.isSafeInteger(paise)) {
    throw new RangeError('amountPaise must be a safe integer.');
  }
  const negative = paise < 0;
  const abs = BigInt(Math.abs(paise));
  const rupeesBig = abs / 100n;
  const remPaise = Number(abs % 100n);

  let formattedRupees: string;
  if (rupeesBig <= BigInt(Number.MAX_SAFE_INTEGER)) {
    formattedRupees = rupeeWholeFormatter.format(Number(rupeesBig));
  } else {
    formattedRupees = `₹${rupeesBig.toString()}`;
  }

  const sign = negative ? '-' : '';
  return `${sign}${formattedRupees}${remPaise === 0 ? '' : `.${String(remPaise).padStart(2, '0')}`}`;
}

/** Formats an arbitrary-length integer paise string (from DB/API) into INR. */
export function formatPaiseStringToINR(value: string): string {
  const n = BigInt(value || '0');
  const safeMax = BigInt(Number.MAX_SAFE_INTEGER);
  if (n >= -safeMax && n <= safeMax) {
    const formatted = formatPaiseToINR(Number(n));
    return formatted.includes('.') ? formatted : `${formatted}.00`;
  }
  const sign = n < 0n ? '-' : '';
  const abs = n < 0n ? -n : n;
  return `${sign}₹${new Intl.NumberFormat('en-IN').format(abs / 100n)}.${String(abs % 100n).padStart(2, '0')}`;
}

/**
 * Converts stored integer paise back into a plain decimal string for form inputs.
 * Examples: 9900 -> "99", 9950 -> "99.50", 18 -> "0.18", 0 -> "0".
 */
export function formatPaiseToRupeesInput(paise: number): string {
  if (!Number.isSafeInteger(paise) || paise < 0) {
    throw new RangeError('paise must be a non-negative safe integer.');
  }
  const abs = BigInt(paise);
  const rupees = abs / 100n;
  const rem = Number(abs % 100n);
  if (rem === 0) return rupees.toString();
  return `${rupees.toString()}.${String(rem).padStart(2, '0')}`;
}

/**
 * Strictly parses a decimal INR string into non-negative safe-integer paise via string splitting.
 * Rejects negatives, >2 decimal places, non-numeric characters, and safe-integer overflow.
 */
export function parseRupeesInputToPaise(value: string): ParseIntegerResult {
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: false, error: 'Amount in INR is required.' };
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, error: 'Amount cannot be negative.' };
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    return {
      ok: false,
      error: 'Enter a valid non-negative INR amount with at most 2 decimal places (e.g., 99 or 0.18).',
    };
  }

  const [rupeesPart, paisePart = ''] = trimmed.split('.');
  const paddedPaise = paisePart.padEnd(2, '0');
  const paiseBig = BigInt(rupeesPart) * 100n + BigInt(paddedPaise);
  if (paiseBig > BigInt(MAX_SAFE_INTEGER)) {
    return { ok: false, error: 'Amount exceeds the maximum supported value.' };
  }

  return { ok: true, value: Number(paiseBig) };
}

/**
 * Formats basis points (0..10000) to human percentage string using integer math.
 * Examples: 1000 -> "10%", 1500 -> "15%", 1850 -> "18.5%", 1825 -> "18.25%".
 */
export function formatBasisPointsPercent(bps: number): string {
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10_000) {
    throw new RangeError('basisPoints must be an integer between 0 and 10000.');
  }
  const whole = Math.floor(bps / 100);
  const frac = bps % 100;
  if (frac === 0) return `${whole}%`;
  const trimmedFrac = frac % 10 === 0 ? String(Math.floor(frac / 10)) : String(frac).padStart(2, '0');
  return `${whole}.${trimmedFrac}%`;
}

export function formatBasisPointsToPercentInput(bps: number): string {
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10_000) {
    throw new RangeError('basisPoints must be an integer between 0 and 10000.');
  }
  const whole = Math.floor(bps / 100);
  const frac = bps % 100;
  if (frac === 0) return String(whole);
  const trimmedFrac = frac % 10 === 0 ? String(Math.floor(frac / 10)) : String(frac).padStart(2, '0');
  return `${whole}.${trimmedFrac}`;
}

export function parsePercentInputToBasisPoints(value: string): ParseIntegerResult {
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: false, error: 'Percentage is required.' };
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, error: 'Percentage cannot be negative.' };
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    return {
      ok: false,
      error: 'Enter a percentage between 0 and 100 with at most 2 decimal places (e.g., 10 or 12.5).',
    };
  }

  const [wholePart, fracPart = ''] = trimmed.split('.');
  const paddedFrac = fracPart.padEnd(2, '0');
  const bpsBig = BigInt(wholePart) * 100n + BigInt(paddedFrac);
  if (bpsBig > 10_000n) {
    return { ok: false, error: 'Percentage cannot exceed 100%.' };
  }

  return { ok: true, value: Number(bpsBig) };
}

export function parseBoundedIntegerInput(
  value: string,
  options: { label: string; min: number; max: number }
): ParseIntegerResult {
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: false, error: `${options.label} is required.` };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: `${options.label} must be a whole number.` };
  }
  const parsed = BigInt(trimmed);
  if (parsed < BigInt(options.min)) {
    return { ok: false, error: `${options.label} must be at least ${options.min}.` };
  }
  if (parsed > BigInt(options.max)) {
    return { ok: false, error: `${options.label} must not exceed ${options.max}.` };
  }
  return { ok: true, value: Number(parsed) };
}

export function createInitialDraftFormValues(
  offer: PricingOffer,
  effectiveFrom: string = getKolkataTodayIsoDate()
): PricingDraftFormValues {
  if (offer === 'LAUNCH') {
    return {
      versionId: '',
      offer: 'LAUNCH',
      effectiveFrom,
      firstPropertyMonthlyRupees: '50',
      additionalPropertyMonthlyRupees: '50',
      perBedMonthlyRupees: '1',
      minimumMonthlyRupees: '99',
      annualDiscountPercent: '10',
      trialDurationDays: '30',
      priceLockMonths: '12',
      whatsappUtilityPerMessageRupees: '0.18',
      whatsappMarketingPerMessageRupees: '1.35',
      emailFreePerBedPerMonth: '10',
      inAppPerMessagePaise: 0,
    };
  }

  return {
    versionId: '',
    offer: 'STANDARD',
    effectiveFrom,
    firstPropertyMonthlyRupees: '99',
    additionalPropertyMonthlyRupees: '50',
    perBedMonthlyRupees: '3',
    minimumMonthlyRupees: '149',
    annualDiscountPercent: '15',
    trialDurationDays: '30',
    priceLockMonths: '',
    whatsappUtilityPerMessageRupees: '0.18',
    whatsappMarketingPerMessageRupees: '1.35',
    emailFreePerBedPerMonth: '10',
    inAppPerMessagePaise: 0,
  };
}

export function draftFormValuesFromDetails(
  details: PricingVersionDetails
): PricingDraftFormValues {
  return {
    versionId: details.versionId,
    offer: details.offer,
    effectiveFrom: details.effectiveFrom,
    firstPropertyMonthlyRupees: formatPaiseToRupeesInput(details.firstPropertyMonthlyPaise),
    additionalPropertyMonthlyRupees: formatPaiseToRupeesInput(
      details.additionalPropertyMonthlyPaise
    ),
    perBedMonthlyRupees: formatPaiseToRupeesInput(details.perBedMonthlyPaise),
    minimumMonthlyRupees: formatPaiseToRupeesInput(details.minimumMonthlyPaise),
    annualDiscountPercent: formatBasisPointsToPercentInput(details.annualDiscountBasisPoints),
    trialDurationDays: String(details.trialDurationDays),
    priceLockMonths: details.priceLockMonths === null ? '' : String(details.priceLockMonths),
    whatsappUtilityPerMessageRupees: formatPaiseToRupeesInput(
      details.whatsappUtilityPerMessagePaise
    ),
    whatsappMarketingPerMessageRupees: formatPaiseToRupeesInput(
      details.whatsappMarketingPerMessagePaise
    ),
    emailFreePerBedPerMonth: String(details.emailFreePerBedPerMonth),
    inAppPerMessagePaise: 0,
  };
}

export function validateDraftFormValues(
  values: PricingDraftFormValues
): PricingDraftValidationResult {
  const errors: Partial<Record<PricingDraftFieldKey, string>> = {};

  const trimmedVersionId = values.versionId.trim();
  if (!VERSION_ID_REGEX.test(trimmedVersionId)) {
    errors.versionId =
      'Version ID must start with a letter or digit and use 1–100 characters (letters, digits, ., _, -).';
  }

  const trimmedEffectiveFrom = values.effectiveFrom.trim();
  if (!isValidIsoCalendarDate(trimmedEffectiveFrom)) {
    errors.effectiveFrom = 'Effective date must be a valid YYYY-MM-DD date.';
  }

  const firstProp = parseRupeesInputToPaise(values.firstPropertyMonthlyRupees);
  if (!firstProp.ok) errors.firstPropertyMonthlyRupees = firstProp.error;

  const addProp = parseRupeesInputToPaise(values.additionalPropertyMonthlyRupees);
  if (!addProp.ok) errors.additionalPropertyMonthlyRupees = addProp.error;

  const perBed = parseRupeesInputToPaise(values.perBedMonthlyRupees);
  if (!perBed.ok) errors.perBedMonthlyRupees = perBed.error;

  const minMonthly = parseRupeesInputToPaise(values.minimumMonthlyRupees);
  if (!minMonthly.ok) errors.minimumMonthlyRupees = minMonthly.error;

  const annualDiscount = parsePercentInputToBasisPoints(values.annualDiscountPercent);
  if (!annualDiscount.ok) errors.annualDiscountPercent = annualDiscount.error;

  const trialDays = parseBoundedIntegerInput(values.trialDurationDays, {
    label: 'Trial duration',
    min: 1,
    max: PG_INT4_MAX,
  });
  if (!trialDays.ok) errors.trialDurationDays = trialDays.error;

  let priceLockMonths: number | null = null;
  const trimmedPriceLock = values.priceLockMonths.trim();
  if (trimmedPriceLock !== '') {
    const parsedPriceLock = parseBoundedIntegerInput(trimmedPriceLock, {
      label: 'Price lock months',
      min: 0,
      max: PG_INT4_MAX,
    });
    if (!parsedPriceLock.ok) {
      errors.priceLockMonths = parsedPriceLock.error;
    } else {
      priceLockMonths = parsedPriceLock.value;
    }
  }

  const whatsappUtility = parseRupeesInputToPaise(values.whatsappUtilityPerMessageRupees);
  if (!whatsappUtility.ok) errors.whatsappUtilityPerMessageRupees = whatsappUtility.error;

  const whatsappMarketing = parseRupeesInputToPaise(values.whatsappMarketingPerMessageRupees);
  if (!whatsappMarketing.ok) errors.whatsappMarketingPerMessageRupees = whatsappMarketing.error;

  const freeEmails = parseBoundedIntegerInput(values.emailFreePerBedPerMonth, {
    label: 'Free email allowance per bed/month',
    min: 0,
    max: PG_INT4_MAX,
  });
  if (!freeEmails.ok) errors.emailFreePerBedPerMonth = freeEmails.error;

  if (values.inAppPerMessagePaise !== 0) {
    errors.inAppPerMessagePaise = 'In-app notification pricing must remain ₹0 (free).';
  }

  if (
    Object.keys(errors).length > 0 ||
    !firstProp.ok ||
    !addProp.ok ||
    !perBed.ok ||
    !minMonthly.ok ||
    !annualDiscount.ok ||
    !trialDays.ok ||
    !whatsappUtility.ok ||
    !whatsappMarketing.ok ||
    !freeEmails.ok
  ) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: {},
    payload: {
      versionId: trimmedVersionId,
      offer: values.offer,
      effectiveFrom: trimmedEffectiveFrom,
      firstPropertyMonthlyPaise: firstProp.value,
      additionalPropertyMonthlyPaise: addProp.value,
      perBedMonthlyPaise: perBed.value,
      minimumMonthlyPaise: minMonthly.value,
      annualDiscountBasisPoints: annualDiscount.value,
      trialDurationDays: trialDays.value,
      priceLockMonths,
      whatsappUtilityPerMessagePaise: whatsappUtility.value,
      whatsappMarketingPerMessagePaise: whatsappMarketing.value,
      emailFreePerBedPerMonth: freeEmails.value,
      inAppPerMessagePaise: 0,
    },
  };
}

export function toUpdateDraftPayload(
  revision: number,
  currentPayload: CreatePricingDraftPayload,
  baselineDetails?: PricingVersionDetails
): UpdatePricingDraftPayload | null {
  if (!baselineDetails) {
    return {
      revision,
      effectiveFrom: currentPayload.effectiveFrom,
      firstPropertyMonthlyPaise: currentPayload.firstPropertyMonthlyPaise,
      additionalPropertyMonthlyPaise: currentPayload.additionalPropertyMonthlyPaise,
      perBedMonthlyPaise: currentPayload.perBedMonthlyPaise,
      minimumMonthlyPaise: currentPayload.minimumMonthlyPaise,
      annualDiscountBasisPoints: currentPayload.annualDiscountBasisPoints,
      trialDurationDays: currentPayload.trialDurationDays,
      priceLockMonths: currentPayload.priceLockMonths,
      whatsappUtilityPerMessagePaise: currentPayload.whatsappUtilityPerMessagePaise,
      whatsappMarketingPerMessagePaise: currentPayload.whatsappMarketingPerMessagePaise,
      emailFreePerBedPerMonth: currentPayload.emailFreePerBedPerMonth,
      inAppPerMessagePaise: 0,
    };
  }

  const patch: UpdatePricingDraftPayload = { revision };
  let hasChanges = false;

  if (currentPayload.effectiveFrom !== baselineDetails.effectiveFrom) {
    patch.effectiveFrom = currentPayload.effectiveFrom;
    hasChanges = true;
  }
  if (currentPayload.firstPropertyMonthlyPaise !== baselineDetails.firstPropertyMonthlyPaise) {
    patch.firstPropertyMonthlyPaise = currentPayload.firstPropertyMonthlyPaise;
    hasChanges = true;
  }
  if (
    currentPayload.additionalPropertyMonthlyPaise !== baselineDetails.additionalPropertyMonthlyPaise
  ) {
    patch.additionalPropertyMonthlyPaise = currentPayload.additionalPropertyMonthlyPaise;
    hasChanges = true;
  }
  if (currentPayload.perBedMonthlyPaise !== baselineDetails.perBedMonthlyPaise) {
    patch.perBedMonthlyPaise = currentPayload.perBedMonthlyPaise;
    hasChanges = true;
  }
  if (currentPayload.minimumMonthlyPaise !== baselineDetails.minimumMonthlyPaise) {
    patch.minimumMonthlyPaise = currentPayload.minimumMonthlyPaise;
    hasChanges = true;
  }
  if (currentPayload.annualDiscountBasisPoints !== baselineDetails.annualDiscountBasisPoints) {
    patch.annualDiscountBasisPoints = currentPayload.annualDiscountBasisPoints;
    hasChanges = true;
  }
  if (currentPayload.trialDurationDays !== baselineDetails.trialDurationDays) {
    patch.trialDurationDays = currentPayload.trialDurationDays;
    hasChanges = true;
  }
  if (currentPayload.priceLockMonths !== baselineDetails.priceLockMonths) {
    patch.priceLockMonths = currentPayload.priceLockMonths;
    hasChanges = true;
  }
  if (
    currentPayload.whatsappUtilityPerMessagePaise !== baselineDetails.whatsappUtilityPerMessagePaise
  ) {
    patch.whatsappUtilityPerMessagePaise = currentPayload.whatsappUtilityPerMessagePaise;
    hasChanges = true;
  }
  if (
    currentPayload.whatsappMarketingPerMessagePaise !==
    baselineDetails.whatsappMarketingPerMessagePaise
  ) {
    patch.whatsappMarketingPerMessagePaise = currentPayload.whatsappMarketingPerMessagePaise;
    hasChanges = true;
  }
  if (currentPayload.emailFreePerBedPerMonth !== baselineDetails.emailFreePerBedPerMonth) {
    patch.emailFreePerBedPerMonth = currentPayload.emailFreePerBedPerMonth;
    hasChanges = true;
  }

  return hasChanges ? patch : null;
}

export function toPreviewDraftPayload(
  payload: CreatePricingDraftPayload
): PricingPreviewDraftPayload {
  return {
    versionId: payload.versionId,
    offer: payload.offer,
    effectiveFrom: payload.effectiveFrom,
    firstPropertyMonthlyPaise: payload.firstPropertyMonthlyPaise,
    additionalPropertyMonthlyPaise: payload.additionalPropertyMonthlyPaise,
    perBedMonthlyPaise: payload.perBedMonthlyPaise,
    minimumMonthlyPaise: payload.minimumMonthlyPaise,
    annualDiscountBasisPoints: payload.annualDiscountBasisPoints,
    trialDurationDays: payload.trialDurationDays,
    priceLockMonths: payload.priceLockMonths,
    whatsappUtilityPerMessagePaise: payload.whatsappUtilityPerMessagePaise,
    whatsappMarketingPerMessagePaise: payload.whatsappMarketingPerMessagePaise,
    emailFreePerBedPerMonth: payload.emailFreePerBedPerMonth,
    inAppPerMessagePaise: 0,
  };
}

const EDITABLE_DRAFT_FIELD_KEYS: readonly EditableDraftStringFieldKey[] = [
  'effectiveFrom',
  'firstPropertyMonthlyRupees',
  'additionalPropertyMonthlyRupees',
  'perBedMonthlyRupees',
  'minimumMonthlyRupees',
  'annualDiscountPercent',
  'trialDurationDays',
  'priceLockMonths',
  'whatsappUtilityPerMessageRupees',
  'whatsappMarketingPerMessageRupees',
  'emailFreePerBedPerMonth',
];

function areEditableFieldsEqual(
  key: EditableDraftStringFieldKey,
  left: string,
  right: string
): boolean {
  const leftTrimmed = left.trim();
  const rightTrimmed = right.trim();
  if (leftTrimmed === rightTrimmed) {
    return true;
  }

  switch (key) {
    case 'effectiveFrom':
      return false;
    case 'firstPropertyMonthlyRupees':
    case 'additionalPropertyMonthlyRupees':
    case 'perBedMonthlyRupees':
    case 'minimumMonthlyRupees':
    case 'whatsappUtilityPerMessageRupees':
    case 'whatsappMarketingPerMessageRupees': {
      const parsedLeft = parseRupeesInputToPaise(leftTrimmed);
      const parsedRight = parseRupeesInputToPaise(rightTrimmed);
      return parsedLeft.ok && parsedRight.ok && parsedLeft.value === parsedRight.value;
    }
    case 'annualDiscountPercent': {
      const parsedLeft = parsePercentInputToBasisPoints(leftTrimmed);
      const parsedRight = parsePercentInputToBasisPoints(rightTrimmed);
      return parsedLeft.ok && parsedRight.ok && parsedLeft.value === parsedRight.value;
    }
    case 'trialDurationDays': {
      const parsedLeft = parseBoundedIntegerInput(leftTrimmed, {
        label: 'Trial duration',
        min: 1,
        max: PG_INT4_MAX,
      });
      const parsedRight = parseBoundedIntegerInput(rightTrimmed, {
        label: 'Trial duration',
        min: 1,
        max: PG_INT4_MAX,
      });
      return parsedLeft.ok && parsedRight.ok && parsedLeft.value === parsedRight.value;
    }
    case 'emailFreePerBedPerMonth': {
      const parsedLeft = parseBoundedIntegerInput(leftTrimmed, {
        label: 'Free email allowance per bed/month',
        min: 0,
        max: PG_INT4_MAX,
      });
      const parsedRight = parseBoundedIntegerInput(rightTrimmed, {
        label: 'Free email allowance per bed/month',
        min: 0,
        max: PG_INT4_MAX,
      });
      return parsedLeft.ok && parsedRight.ok && parsedLeft.value === parsedRight.value;
    }
    case 'priceLockMonths': {
      if (leftTrimmed === '' || rightTrimmed === '') {
        return leftTrimmed === rightTrimmed;
      }
      const parsedLeft = parseBoundedIntegerInput(leftTrimmed, {
        label: 'Price lock months',
        min: 0,
        max: PG_INT4_MAX,
      });
      const parsedRight = parseBoundedIntegerInput(rightTrimmed, {
        label: 'Price lock months',
        min: 0,
        max: PG_INT4_MAX,
      });
      return parsedLeft.ok && parsedRight.ok && parsedLeft.value === parsedRight.value;
    }
  }
}

export function isDraftFormDirty(
  current: PricingDraftFormValues,
  baseline: PricingDraftFormValues
): boolean {
  if (current.versionId.trim() !== baseline.versionId.trim()) return true;
  if (current.offer !== baseline.offer) return true;
  return EDITABLE_DRAFT_FIELD_KEYS.some(
    (key) => !areEditableFieldsEqual(key, current[key], baseline[key])
  );
}

/**
 * Resolves an HTTP 409 STALE_PRICING_VERSION reload:
 * updates baseline & revision to the latest server state while preserving any
 * fields the administrator edited locally. Reports fields where both admins made changes.
 */
export function mergeLatestDraftPreservingEdits(params: {
  currentForm: PricingDraftFormValues;
  baselineForm: PricingDraftFormValues;
  latestServerVersion: PricingVersionDetails;
}): ConflictResolutionResult {
  const newBaseline = draftFormValuesFromDetails(params.latestServerVersion);
  const mergedForm: PricingDraftFormValues = { ...newBaseline };
  const preservedFields: EditableDraftStringFieldKey[] = [];
  const conflictingFields: EditableDraftStringFieldKey[] = [];

  for (const key of EDITABLE_DRAFT_FIELD_KEYS) {
    const adminEdited = !areEditableFieldsEqual(
      key,
      params.currentForm[key],
      params.baselineForm[key]
    );
    if (adminEdited) {
      const serverChanged = !areEditableFieldsEqual(
        key,
        newBaseline[key],
        params.baselineForm[key]
      );
      if (
        serverChanged &&
        !areEditableFieldsEqual(key, params.currentForm[key], newBaseline[key])
      ) {
        conflictingFields.push(key);
      }
      mergedForm[key] = params.currentForm[key];
      preservedFields.push(key);
    }
  }

  return {
    mergedForm,
    newBaseline,
    latestRevision: params.latestServerVersion.revision,
    preservedFields,
    conflictingFields,
  };
}

/**
 * Client-side UX hint mirroring server `evaluateSafePricingRetirement` (Asia/Kolkata).
 * The server always enforces safe retirement authoritatively in a serialized DB transaction.
 */
export function getSafeRetirementGuidance(params: {
  target: Pick<PricingVersionHistoryItem, 'versionId' | 'offer' | 'effectiveFrom' | 'status'>;
  knownPublishedSameOffer?: ReadonlyArray<
    Pick<PricingVersionHistoryItem, 'versionId' | 'offer' | 'effectiveFrom' | 'status'>
  >;
  hasCompletePublishedList?: boolean;
  asOfDate?: string;
}): SafeRetirementGuidance {
  const asOfDate = params.asOfDate ?? getKolkataTodayIsoDate();

  if (params.target.status !== 'PUBLISHED') {
    return {
      likelySafe: false,
      reason: 'NOT_PUBLISHED',
      message: 'Only PUBLISHED pricing versions can be retired.',
      asOfDate,
    };
  }

  if (params.target.effectiveFrom > asOfDate) {
    return {
      likelySafe: true,
      reason: 'FUTURE_EFFECTIVE',
      message: `Future-dated version (effective ${params.target.effectiveFrom} IST, after today ${asOfDate} IST). Safe to retire before it takes effect.`,
      asOfDate,
    };
  }

  const publishedList = params.knownPublishedSameOffer ?? [];
  const activeCandidates = publishedList
    .filter(
      (item) =>
        item.offer === params.target.offer &&
        item.status === 'PUBLISHED' &&
        item.effectiveFrom <= asOfDate
    )
    .sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom));

  const currentEffective = activeCandidates[0];
  if (currentEffective && currentEffective.versionId !== params.target.versionId) {
    return {
      likelySafe: true,
      reason: 'SUPERSEDED_HISTORICAL',
      message: `Superseded by ${currentEffective.versionId} (effective ${currentEffective.effectiveFrom}). Server will verify before retiring.`,
      asOfDate,
    };
  }

  if (currentEffective && currentEffective.versionId === params.target.versionId) {
    const isFallback = activeCandidates.length > 1;
    return {
      likelySafe: false,
      reason: isFallback ? 'FALLBACK_TO_OLDER' : 'SOLE_EFFECTIVE',
      message: isFallback
        ? 'Blocked: retiring the currently effective version would silently fall back to an older published version.'
        : 'Blocked: retiring the currently effective version would leave no active pricing version for this offer.',
      asOfDate,
    };
  }

  if (params.hasCompletePublishedList === false || publishedList.length === 0) {
    return {
      likelySafe: null,
      reason: 'INSUFFICIENT_CONTEXT',
      message: `Effective date (${params.target.effectiveFrom}) is on or before today (${asOfDate} IST). The server will block retirement if this is the currently effective version for ${params.target.offer}.`,
      asOfDate,
    };
  }

  return {
    likelySafe: false,
    reason: 'SOLE_EFFECTIVE',
    message:
      'Blocked: retiring the currently effective version would leave no active pricing version for this offer.',
    asOfDate,
  };
}
