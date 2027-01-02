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

const OCR_TIMEOUT_MS = 25_000;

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
  /\b(cashback|reward|scratch|offer|discount|avail(?:able)?\s+bal(?:ance)?|wallet\s+bal(?:ance)?|upi\s+lite\s+bal(?:ance)?|closing\s+bal(?:ance)?|opening\s+bal(?:ance)?|account\s+bal(?:ance)?|min(?:imum)?\s+bal(?:ance)?|limit|mobile|phone|call|room\s*(?:no\.?)?\s*\d|bed\s*\d|floor\s*\d|pin(?:code)?|gst|convenience\s+fee)\b/i;
const PRIMARY_PAYMENT_KEYWORD_REGEX =
  /\b(paid(?:\s+to)?|sent(?:\s+to)?|amount|payment\s+successful|debited(?:\s+from)?|transferred|you\s+paid|total|completed|successful|paid\s+successfully)\b/i;
const NEXT_LINE_STATUS_KEYWORD_REGEX =
  /\b(completed|successful|paid\s+successfully|pay\s+again|split\s+expense|rupees|debited|banking\s+name|upi\s+transaction|upi\s+ref)\b/i;

function parseRupeeToken(rawNumber: string, rawDecimal?: string): number | null {
  const cleanedWhole = rawNumber.replace(/,/g, '').trim();
  if (!/^\d{1,7}$/.test(cleanedWhole)) return null;
  const numStr = rawDecimal ? `${cleanedWhole}.${rawDecimal}` : cleanedWhole;
  const parsed = Number(numStr);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 500_000) return null;
  return Math.round(parsed);
}

const ENGLISH_NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const ENGLISH_SCALE_WORDS: Record<string, number> = {
  hundred: 100,
  thousand: 1000,
  lakh: 100_000,
  lac: 100_000,
};

/**
 * Parses Paytm / PhonePe / Bank receipt phrases like "Rupees Five Hundred Only"
 * or "Rupees Three Thousand Only".
 */
function parseIndianRupeesWords(line: string): number | null {
  const match = /\brupees\s+([a-z\s-]+?)(?:\s+only)?\s*$/i.exec(line.trim());
  if (!match) return null;
  const tokens = match[1]
    .toLowerCase()
    .replace(/[-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w && w !== 'and');
  if (tokens.length === 0) return null;

  let total = 0;
  let current = 0;
  let recognizedAny = false;

  for (const token of tokens) {
    if (token in ENGLISH_NUMBER_WORDS) {
      current += ENGLISH_NUMBER_WORDS[token];
      recognizedAny = true;
    } else if (token === 'hundred') {
      current = (current || 1) * 100;
      recognizedAny = true;
    } else if (token in ENGLISH_SCALE_WORDS) {
      const scale = ENGLISH_SCALE_WORDS[token];
      total += (current || 1) * scale;
      current = 0;
      recognizedAny = true;
    } else if (token === 'paise' || token === 'paisa') {
      break;
    } else {
      return null;
    }
  }

  const finalVal = total + current;
  if (!recognizedAny || !Number.isFinite(finalVal) || finalVal < 1 || finalVal > 500_000) {
    return null;
  }
  return Math.round(finalVal);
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
    // Alphanumeric Transaction IDs like T2601011942184930219421 or P20270102...
    .replace(/\b[A-Za-z]{1,4}\d{6,}[A-Za-z0-9]*\b/g, ' ')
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
    /(?:₹|Rs\.?|INR|Re\.?|¥|€)\s*([0-9]{1,3}(?:,[0-9]{2,3})+|[0-9]+)(?:\.([0-9]{1,2}))?(?!\d)/gi;
  const keywordAmountRegex =
    /\b(?:paid|amount|amt|sent|debited|payment\s+successful|you\s+paid|total)\b[^\d\n]{0,60}(?:₹|Rs\.?|INR|Re\.?|¥|€)?\s*([0-9]{1,3}(?:,[0-9]{2,3})+|[0-9]+)(?:\.([0-9]{1,2}))?(?!\d)/gi;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    if (AMOUNT_EXCLUDE_LINE_REGEX.test(rawLine)) continue;

    const rupeeWordVal = parseIndianRupeesWords(rawLine);
    if (rupeeWordVal !== null) {
      pushUnique(highKeywordMatches, rupeeWordVal);
    }

    const sanitized = stripNonAmountTokens(rawLine);
    const prevLine = i > 0 ? lines[i - 1] : '';
    const nextLine = i < lines.length - 1 ? lines[i + 1] : '';
    const hasPrimaryKeyword =
      PRIMARY_PAYMENT_KEYWORD_REGEX.test(rawLine) || PRIMARY_PAYMENT_KEYWORD_REGEX.test(prevLine);
    const hasAdjacentStatus =
      hasPrimaryKeyword || NEXT_LINE_STATUS_KEYWORD_REGEX.test(nextLine);

    // Pass 1a: Explicit keyword + amount on same line (even across merchant name columns)
    keywordAmountRegex.lastIndex = 0;
    let kwMatch: RegExpExecArray | null;
    while ((kwMatch = keywordAmountRegex.exec(sanitized)) !== null) {
      const val = parseRupeeToken(kwMatch[1], kwMatch[2]);
      if (val !== null && !isLikelyCalendarYear(val, rawLine)) {
        pushUnique(highKeywordMatches, val);
      }
    }

    // Pass 1b: Explicit currency symbol (₹ / Rs. / INR / ¥ / €)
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

    // Pass 1c: Standalone hero line with misread currency symbol (?, F, Z, R, =) or next to payment keyword
    const standaloneHeroMatch =
      /^\s*(?:[?FRZt=§*]\s*)?([0-9]{1,3}(?:,[0-9]{2,3})+|[1-9][0-9]{0,5})(?:\.([0-9]{1,2}))?\s*$/.exec(
        sanitized
      );
    if (standaloneHeroMatch && hasAdjacentStatus) {
      const val = parseRupeeToken(standaloneHeroMatch[1], standaloneHeroMatch[2]);
      if (val !== null && !isLikelyCalendarYear(val, rawLine) && !(val >= 2020 && val <= 2035)) {
        pushUnique(mediumMatches, val);
      }
    }
  }

  // Pass 2: Formatted amounts (comma-separated, decimals, or standalone integers) when Tesseract missed ₹
  const topHalfCutoff = Math.max(1, Math.ceil(lines.length * 0.7));
  const formattedStandaloneRegex =
    /(?:^|\s)(?:[?FRZt=§*]\s*)?([0-9]{1,3}(?:,[0-9]{2,3})+|[0-9]+)\.([0-9]{2})(?!\d)/g;
  const commaOnlyRegex = /(?:^|\s)(?:[?FRZt=§*]\s*)?([0-9]{1,3}(?:,[0-9]{2,3})+)(?!\d)/g;
  const standaloneIntRegex = /^\s*(?:[?FRZt=§*]\s*)?([1-9][0-9]{0,5})\s*$/;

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

  if (highKeywordMatches.length > 0) {
    return { amount: highKeywordMatches[0], confidence: 'HIGH', rawCandidates: allCandidates };
  }
  if (highCurrencyMatches.length > 0) {
    return { amount: highCurrencyMatches[0], confidence: 'HIGH', rawCandidates: allCandidates };
  }
  if (mediumMatches.length > 0) {
    return { amount: mediumMatches[0], confidence: 'MEDIUM', rawCandidates: allCandidates };
  }
  if (lowMatches.length > 0) {
    return { amount: lowMatches[0], confidence: 'LOW', rawCandidates: allCandidates };
  }

  return { amount: null, confidence: 'NONE', rawCandidates: [] };
}

function confidenceRank(c: AmountConfidence): number {
  switch (c) {
    case 'HIGH':
      return 3;
    case 'MEDIUM':
      return 2;
    case 'LOW':
      return 1;
    default:
      return 0;
  }
}

async function createPreprocessedCanvas(
  file: File | Blob,
  opts: { topCropRatio?: number } = {}
): Promise<HTMLCanvasElement | null> {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return null;

  let objectUrl: string | null = null;
  let bitmap: ImageBitmap | null = null;
  try {
    let srcWidth = 0;
    let srcHeight = 0;
    let drawSource: CanvasImageSource;

    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(file);
      srcWidth = bitmap.width;
      srcHeight = bitmap.height;
      drawSource = bitmap;
    } else {
      objectUrl = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decode failed'));
        el.src = objectUrl!;
      });
      srcWidth = img.naturalWidth || img.width;
      srcHeight = img.naturalHeight || img.height;
      drawSource = img;
    }

    if (!srcWidth || !srcHeight) return null;

    const cropH = opts.topCropRatio
      ? Math.max(1, Math.round(srcHeight * opts.topCropRatio))
      : srcHeight;
    const scale = srcWidth < 900 ? Math.min(2.2, 1100 / srcWidth) : srcWidth > 1600 ? 1400 / srcWidth : 1;
    const dstWidth = Math.max(1, Math.round(srcWidth * scale));
    const dstHeight = Math.max(1, Math.round(cropH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = dstWidth;
    canvas.height = dstHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.drawImage(drawSource, 0, 0, srcWidth, cropH, 0, 0, dstWidth, dstHeight);
    const imgData = ctx.getImageData(0, 0, dstWidth, dstHeight);
    const px = imgData.data;

    let lumSum = 0;
    const pixelCount = px.length / 4;
    for (let i = 0; i < px.length; i += 4) {
      lumSum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    }
    const isDarkTheme = pixelCount > 0 && lumSum / pixelCount < 128;

    for (let i = 0; i < px.length; i += 4) {
      let lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      if (isDarkTheme) {
        lum = 255 - lum;
      }
      // Gentle contrast stretch so white-on-purple/blue headers become crisp black-on-white
      const stretched = Math.max(0, Math.min(255, Math.round((lum - 128) * 1.45 + 128)));
      px[i] = stretched;
      px[i + 1] = stretched;
      px[i + 2] = stretched;
    }

    ctx.putImageData(imgData, 0, 0);
    return canvas;
  } catch {
    return null;
  } finally {
    if (bitmap && typeof bitmap.close === 'function') {
      bitmap.close();
    }
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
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

  let worker: {
    recognize: (img: File | Blob | HTMLCanvasElement) => Promise<{ data?: { text?: string } }>;
    terminate: () => Promise<unknown>;
  } | null = null;
  try {
    const { createWorker } = await import('tesseract.js');
    const ocrPromise = (async (): Promise<PaymentProofOcrResult> => {
      worker = await createWorker('eng');
      const preprocessed = await createPreprocessedCanvas(file);
      const firstResult = await worker.recognize(preprocessed ?? file);
      const firstText = firstResult?.data?.text;
      let bestUtr = extractUtrFromOcrText(firstText);
      let bestAmount = extractAmountFromOcrText(firstText);
      const mergedCandidates = [...bestAmount.rawCandidates];

      const mergeRawText = (rawText: string | undefined) => {
        if (!rawText) return;
        const utrRes = extractUtrFromOcrText(rawText);
        if (
          utrRes.utr &&
          (!bestUtr.utr || (bestUtr.source !== 'LABELED' && utrRes.source === 'LABELED'))
        ) {
          bestUtr = utrRes;
        }
        const amtRes = extractAmountFromOcrText(rawText);
        for (const c of amtRes.rawCandidates) {
          if (!mergedCandidates.includes(c)) mergedCandidates.push(c);
        }
        if (
          amtRes.amount !== null &&
          (bestAmount.amount === null ||
            confidenceRank(amtRes.confidence) > confidenceRank(bestAmount.confidence))
        ) {
          bestAmount = amtRes;
        }
      };

      // If preprocessed pass missed UTR or got low/no amount, fallback to raw original + top hero crop
      if (preprocessed && (!bestUtr.utr || confidenceRank(bestAmount.confidence) < 2)) {
        const rawRes = await worker.recognize(file);
        mergeRawText(rawRes?.data?.text);
      }
      if (confidenceRank(bestAmount.confidence) < 2) {
        const heroCrop = await createPreprocessedCanvas(file, { topCropRatio: 0.55 });
        if (heroCrop) {
          const heroRes = await worker.recognize(heroCrop);
          mergeRawText(heroRes?.data?.text);
        }
      }

      return {
        utr: bestUtr.utr,
        utrConfidence: bestUtr.source,
        amount: bestAmount.amount,
        amountConfidence: bestAmount.confidence,
        rawCandidates: mergedCandidates,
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
