export type UtrExtractionSource = 'LABELED' | 'FALLBACK' | 'NONE';
export type AmountConfidence = 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE';

export interface UtrExtractionResult {
  utr: string | null;
  source: UtrExtractionSource;
  matchedLabel?: string;
}

export interface AmountExtractionResult {
  amount: number | null;
  confidence: AmountConfidence;
  rawCandidates: number[];
}

export interface PaymentProofOcrResult {
  utr: string | null;
  utrConfidence: UtrExtractionSource;
  amount: number | null;
  amountConfidence: AmountConfidence;
  rawCandidates: number[];
}

const OCR_TIMEOUT_MS = 15_000;

function isLikelyMobileNumber12(digits: string): boolean {
  return /^91[6-9]\d{9}$/.test(digits);
}

function isLikelyTimestamp12(digits: string): boolean {
  // Matches YYYYMMDDHHMM like 202701011430 which apps sometimes print in filenames/timestamps
  return /^20[2-3]\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])[0-5]\d$/.test(digits);
}

export function isBogusUtrDigits(digits: string): boolean {
  if (!/^\d{12}$/.test(digits)) return true;
  if (/^(\d)\1{11}$/.test(digits)) return true;
  return false;
}

const LABELED_UTR_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: 'UTR',
    regex: /\bUTR(?:\s*(?:No\.?|Number|ID|Ref(?:erence)?))?\b[^\d\n]{0,18}(\d(?:[\s-]?\d){11})(?!\d)/gi,
  },
  {
    label: 'UPI Transaction ID',
    regex:
      /\bUPI\s*(?:Transaction|Txn)\s*(?:ID|No\.?|Number)\b[^\d\n]{0,18}(\d(?:[\s-]?\d){11})(?!\d)/gi,
  },
  {
    label: 'UPI Ref No',
    regex:
      /\bUPI\s*Ref(?:erence)?(?:\s*(?:No\.?|Number|ID))?\b[^\d\n]{0,18}(\d(?:[\s-]?\d){11})(?!\d)/gi,
  },
  {
    label: 'RRN / Bank Ref',
    regex:
      /\b(?:RRN|Bank\s*Ref(?:erence)?|Transaction\s*Ref(?:erence)?|Ref(?:erence)?\s*No\.?)\b[^\d\n]{0,18}(\d(?:[\s-]?\d){11})(?!\d)/gi,
  },
];

/**
 * Extracts a 12-digit UPI UTR / RRN number from OCR text across Indian payment apps
 * (Google Pay, PhonePe, Paytm, BHIM, CRED, Amazon Pay, and bank apps).
 */
export function extractUtrFromOcrText(rawText: string | null | undefined): UtrExtractionResult {
  const text = String(rawText ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) return { utr: null, source: 'NONE' };

  // Pass 1: Look for explicitly labeled UTR / UPI transaction / UPI Ref IDs (including next-line values)
  for (const { label, regex } of LABELED_UTR_PATTERNS) {
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const candidate = (match[1] ?? '').replace(/\D/g, '');
      if (candidate.length === 12 && !isBogusUtrDigits(candidate) && !isLikelyMobileNumber12(candidate)) {
        return { utr: candidate, source: 'LABELED', matchedLabel: label };
      }
    }
  }

  // Also check "Label\n<12 digits>" where OCR puts label and value on adjacent lines
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = 0; i < lines.length - 1; i += 1) {
    const line = lines[i];
    if (
      /\b(UTR|UPI\s*(?:transaction|txn|ref(?:erence)?)|RRN|Ref(?:erence)?\s*(?:No|ID|Number))\b/i.test(line) &&
      !/\bGoogle\s+transaction\s+ID\b/i.test(line)
    ) {
      const nextDigitsMatch = /(?:^|[^\d])(\d(?:[\s-]?\d){11})(?!\d)/.exec(lines[i + 1]);
      if (nextDigitsMatch) {
        const candidate = nextDigitsMatch[1].replace(/\D/g, '');
        if (candidate.length === 12 && !isBogusUtrDigits(candidate) && !isLikelyMobileNumber12(candidate)) {
          return { utr: candidate, source: 'LABELED', matchedLabel: 'Adjacent Line UTR' };
        }
      }
    }
  }

  // Pass 2: Fallback standalone 12-digit numbers (excluding +91 phone numbers and timestamps)
  const fallbackCandidates: string[] = [];
  const genericRegex = /(?<!\d)(\d(?:[\s-]?\d){11})(?!\d)/g;
  let genericMatch: RegExpExecArray | null;
  while ((genericMatch = genericRegex.exec(text)) !== null) {
    const candidate = genericMatch[1].replace(/\D/g, '');
    if (
      candidate.length === 12 &&
      !isBogusUtrDigits(candidate) &&
      !isLikelyMobileNumber12(candidate) &&
      !isLikelyTimestamp12(candidate)
    ) {
      fallbackCandidates.push(candidate);
    }
  }

  if (fallbackCandidates.length > 0) {
    return { utr: fallbackCandidates[0], source: 'FALLBACK' };
  }

  return { utr: null, source: 'NONE' };
}

const AMOUNT_EXCLUDE_LINE_REGEX =
  /\b(cashback|reward|scratch|offer|discount|avail\s+bal|available\s+balance|wallet\s+balance|limit|mobile|phone|call)\b/i;
const PRIMARY_PAYMENT_KEYWORD_REGEX =
  /\b(paid(?:\s+to)?|sent(?:\s+to)?|amount|payment\s+successful|debited|transferred|you\s+paid|total)\b/i;

function parseRupeeToken(rawNumber: string, rawDecimal?: string): number | null {
  const cleanedWhole = rawNumber.replace(/,/g, '').trim();
  if (!/^\d{1,7}$/.test(cleanedWhole)) return null;
  const numStr = rawDecimal ? `${cleanedWhole}.${rawDecimal}` : cleanedWhole;
  const parsed = Number(numStr);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 500_000) return null;
  return Math.round(parsed);
}

function stripNonAmountTokens(line: string): string {
  return line
    // Dates: DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD
    .replace(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, ' ')
    .replace(/\b\d{4}[/-]\d{1,2}[/-]\d{1,2}\b/g, ' ')
    // Times: 14:30, 09:05 PM
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?\b/gi, ' ')
    // UPI IDs / emails (user123@okaxis)
    .replace(/[A-Za-z0-9._-]+@[A-Za-z0-9.-]+/g, ' ')
    // 10-digit Indian mobile numbers (+91 9876543210 or 9876543210)
    .replace(/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g, ' ')
    // Long IDs / 12-digit UTRs (with optional spaces/hyphens)
    .replace(/\b\d(?:[\s-]?\d){7,}\b/g, ' ')
    // Masked account/card digits (XX1234, ****1234)
    .replace(/(?:X{2,}|\*{2,})\d{2,6}\b/gi, ' ');
}

function isLikelyCalendarYear(value: number, line: string): boolean {
  if (value < 1990 || value > 2039) return false;
  return /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|20\d{2})\b/i.test(line);
}

/**
 * Extracts the paid ₹ amount and confidence from OCR text across Indian UPI apps
 * (GPay, PhonePe, Paytm, BHIM, CRED, Amazon Pay, and bank apps).
 */
export function extractAmountFromOcrText(rawText: string | null | undefined): AmountExtractionResult {
  const text = String(rawText ?? '').replace(/\u00A0/g, ' ').replace(/\r\n?/g, '\n').trim();
  if (!text) return { amount: null, confidence: 'NONE', rawCandidates: [] };

  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const highKeywordMatches: number[] = [];
  const highCurrencyMatches: number[] = [];
  const mediumMatches: number[] = [];
  const lowMatches: number[] = [];
  const allCandidates: number[] = [];

  const pushUnique = (target: number[], val: number) => {
    if (!target.includes(val)) target.push(val);
    if (!allCandidates.includes(val)) allCandidates.push(val);
  };

  const currencyRegex =
    /(?:₹|Rs\.?|INR)\s*([0-9]{1,3}(?:,[0-9]{2,3})+|[0-9]+)(?:\.([0-9]{1,2}))?(?!\d)/gi;
  const keywordAmountRegex =
    /\b(?:paid|amount|sent|debited|payment\s+successful|you\s+paid|total)\b[^\d\n]{0,20}(?:₹|Rs\.?|INR)?\s*([0-9]{1,3}(?:,[0-9]{2,3})+|[0-9]+)(?:\.([0-9]{1,2}))?(?!\d)/gi;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    if (AMOUNT_EXCLUDE_LINE_REGEX.test(rawLine)) continue;

    const sanitized = stripNonAmountTokens(rawLine);
    const prevLine = i > 0 ? lines[i - 1] : '';
    const hasPrimaryKeyword =
      PRIMARY_PAYMENT_KEYWORD_REGEX.test(rawLine) || PRIMARY_PAYMENT_KEYWORD_REGEX.test(prevLine);

    // Pass 1a: Explicit keyword + amount on same line
    keywordAmountRegex.lastIndex = 0;
    let kwMatch: RegExpExecArray | null;
    while ((kwMatch = keywordAmountRegex.exec(sanitized)) !== null) {
      const val = parseRupeeToken(kwMatch[1], kwMatch[2]);
      if (val !== null && !isLikelyCalendarYear(val, rawLine)) {
        pushUnique(highKeywordMatches, val);
      }
    }

    // Pass 1b: Explicit currency symbol (₹ / Rs. / INR)
    currencyRegex.lastIndex = 0;
    let curMatch: RegExpExecArray | null;
    while ((curMatch = currencyRegex.exec(sanitized)) !== null) {
      const val = parseRupeeToken(curMatch[1], curMatch[2]);
      if (val !== null && !isLikelyCalendarYear(val, rawLine)) {
        if (hasPrimaryKeyword) {
          pushUnique(highKeywordMatches, val);
        } else {
          pushUnique(highCurrencyMatches, val);
        }
      }
    }
  }

  if (highKeywordMatches.length > 0) {
    return { amount: highKeywordMatches[0], confidence: 'HIGH', rawCandidates: allCandidates };
  }
  if (highCurrencyMatches.length > 0) {
    return { amount: highCurrencyMatches[0], confidence: 'HIGH', rawCandidates: allCandidates };
  }

  // Pass 2: Top-half formatted amounts (comma-separated or explicit .XX decimals) when Tesseract missed ₹
  const topHalfCutoff = Math.max(1, Math.ceil(lines.length * 0.65));
  const formattedStandaloneRegex =
    /(?:^|\s)(?:[?F]\s*)?([0-9]{1,3}(?:,[0-9]{2,3})+|[0-9]+)\.([0-9]{2})(?!\d)/g;
  const commaOnlyRegex = /(?:^|\s)(?:[?F]\s*)?([0-9]{1,3}(?:,[0-9]{2,3})+)(?!\d)/g;
  const standaloneIntRegex = /^\s*(?:[?F]\s*)?([1-9][0-9]{1,5})\s*$/;

  for (let i = 0; i < topHalfCutoff; i += 1) {
    const rawLine = lines[i];
    if (AMOUNT_EXCLUDE_LINE_REGEX.test(rawLine)) continue;
    const sanitized = stripNonAmountTokens(rawLine);

    formattedStandaloneRegex.lastIndex = 0;
    let decMatch: RegExpExecArray | null;
    while ((decMatch = formattedStandaloneRegex.exec(sanitized)) !== null) {
      const val = parseRupeeToken(decMatch[1], decMatch[2]);
      if (val !== null && !isLikelyCalendarYear(val, rawLine)) {
        pushUnique(mediumMatches, val);
      }
    }

    commaOnlyRegex.lastIndex = 0;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = commaOnlyRegex.exec(sanitized)) !== null) {
      const val = parseRupeeToken(cMatch[1]);
      if (val !== null && !isLikelyCalendarYear(val, rawLine)) {
        pushUnique(mediumMatches, val);
      }
    }

    const intMatch = standaloneIntRegex.exec(sanitized);
    if (intMatch) {
      const val = parseRupeeToken(intMatch[1]);
      if (val !== null && !isLikelyCalendarYear(val, rawLine) && !(val >= 2020 && val <= 2035)) {
        pushUnique(lowMatches, val);
      }
    }
  }

  if (mediumMatches.length > 0) {
    return { amount: mediumMatches[0], confidence: 'MEDIUM', rawCandidates: allCandidates };
  }
  if (lowMatches.length > 0) {
    return { amount: lowMatches[0], confidence: 'LOW', rawCandidates: allCandidates };
  }

  return { amount: null, confidence: 'NONE', rawCandidates: [] };
}

/**
 * Runs client-side OCR (lazy-loading tesseract.js) on a payment screenshot image
 * to auto-fill both the 12-digit UPI UTR number and extracted payment amount.
 * Always fails safe without blocking manual input when OCR cannot read text.
 */
export async function extractPaymentProofFromImageFile(
  file: File | Blob
): Promise<PaymentProofOcrResult> {
  const empty: PaymentProofOcrResult = {
    utr: null,
    utrConfidence: 'NONE',
    amount: null,
    amountConfidence: 'NONE',
    rawCandidates: [],
  };
  if (typeof window === 'undefined' || !file || file.size === 0) {
    return empty;
  }
  if (file.type && !file.type.startsWith('image/')) {
    return empty;
  }

  let worker: { recognize: (img: File | Blob) => Promise<{ data?: { text?: string } }>; terminate: () => Promise<unknown> } | null = null;
  try {
    const { createWorker } = await import('tesseract.js');
    const ocrPromise = (async (): Promise<PaymentProofOcrResult> => {
      worker = await createWorker('eng');
      const result = await worker.recognize(file);
      const rawText = result?.data?.text;
      const utrRes = extractUtrFromOcrText(rawText);
      const amountRes = extractAmountFromOcrText(rawText);
      return {
        utr: utrRes.utr,
        utrConfidence: utrRes.source,
        amount: amountRes.amount,
        amountConfidence: amountRes.confidence,
        rawCandidates: amountRes.rawCandidates,
      };
    })();

    const timeoutPromise = new Promise<PaymentProofOcrResult>((resolve) => {
      setTimeout(() => resolve(empty), OCR_TIMEOUT_MS);
    });

    return await Promise.race([ocrPromise, timeoutPromise]);
  } catch {
    return empty;
  } finally {
    if (worker) {
      try {
        await (worker as { terminate: () => Promise<unknown> }).terminate();
      } catch {
        // Ignore worker cleanup errors
      }
    }
  }
}

/**
 * Runs client-side OCR (lazy-loading tesseract.js) on a payment screenshot image
 * to auto-fill the 12-digit UPI UTR number. Always fails safe without blocking manual input.
 */
export async function extractUtrFromImageFile(file: File | Blob): Promise<UtrExtractionResult> {
  const res = await extractPaymentProofFromImageFile(file);
  return {
    utr: res.utr,
    source: res.utrConfidence,
  };
}
