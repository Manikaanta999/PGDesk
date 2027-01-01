export type UtrExtractionSource = 'LABELED' | 'FALLBACK' | 'NONE';

export interface UtrExtractionResult {
  utr: string | null;
  source: UtrExtractionSource;
  matchedLabel?: string;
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

/**
 * Runs client-side OCR (lazy-loading tesseract.js) on a payment screenshot image
 * to auto-fill the 12-digit UPI UTR number. Always fails safe without blocking manual input.
 */
export async function extractUtrFromImageFile(file: File | Blob): Promise<UtrExtractionResult> {
  if (typeof window === 'undefined' || !file || file.size === 0) {
    return { utr: null, source: 'NONE' };
  }
  if (file.type && !file.type.startsWith('image/')) {
    return { utr: null, source: 'NONE' };
  }

  let worker: { recognize: (img: File | Blob) => Promise<{ data?: { text?: string } }>; terminate: () => Promise<unknown> } | null = null;
  try {
    const { createWorker } = await import('tesseract.js');
    const ocrPromise = (async (): Promise<UtrExtractionResult> => {
      worker = await createWorker('eng');
      const result = await worker.recognize(file);
      return extractUtrFromOcrText(result?.data?.text);
    })();

    const timeoutPromise = new Promise<UtrExtractionResult>((resolve) => {
      setTimeout(() => resolve({ utr: null, source: 'NONE' }), OCR_TIMEOUT_MS);
    });

    return await Promise.race([ocrPromise, timeoutPromise]);
  } catch {
    return { utr: null, source: 'NONE' };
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
