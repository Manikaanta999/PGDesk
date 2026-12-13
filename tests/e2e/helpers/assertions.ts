import './safeEnv.ts';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import Papa from 'papaparse';

export function assertPdfResponse(res: {
  status: number;
  headers: Headers;
  buffer: Buffer;
}, expectedFilenamePart?: string): void {
  assert.equal(res.status, 200, `Expected PDF response 200, got ${res.status}`);
  const contentType = res.headers.get('content-type') || '';
  assert.ok(contentType.includes('application/pdf'), `Expected application/pdf Content-Type, got ${contentType}`);
  assert.ok(res.buffer.length > 100, 'Expected non-trivial PDF buffer');
  assert.equal(res.buffer.subarray(0, 5).toString('ascii'), '%PDF-', 'PDF buffer must begin with %PDF- magic header');
  if (expectedFilenamePart) {
    const disp = res.headers.get('content-disposition') || '';
    assert.ok(disp.includes(expectedFilenamePart), `Expected Content-Disposition to contain ${expectedFilenamePart}, got ${disp}`);
  }
}

export function parseCsv(csvText: string): { headers: string[]; rows: Array<Record<string, string>> } {
  const parsed = Papa.parse<Record<string, string>>(csvText.trim(), {
    header: true,
    skipEmptyLines: true,
  });
  return {
    headers: parsed.meta.fields ?? [],
    rows: parsed.data ?? [],
  };
}

export function assertCsvHeaders(csvText: string, expectedHeaders: string[]): Array<Record<string, string>> {
  const { headers, rows } = parseCsv(csvText);
  assert.deepEqual(headers, expectedHeaders, `CSV headers mismatch: got ${JSON.stringify(headers)}`);
  return rows;
}

export function assertSecurityHeaders(headers: Headers, options?: { expectHsts?: boolean }): void {
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  const frameOptions = headers.get('x-frame-options');
  const csp = headers.get('content-security-policy') || '';
  assert.ok(
    frameOptions === 'DENY' || csp.includes("frame-ancestors 'none'"),
    'Response must restrict framing via X-Frame-Options or CSP frame-ancestors'
  );
  assert.ok(headers.get('referrer-policy'), 'Response must include Referrer-Policy header');
  if (options?.expectHsts) {
    assert.ok(headers.get('strict-transport-security'), 'Expected Strict-Transport-Security header');
  }
}

export function assertErrorShape(
  res: { status: number; body: unknown },
  expectedStatus: number,
  options?: { code?: string; messageIncludes?: string | RegExp }
): void {
  assert.equal(
    res.status,
    expectedStatus,
    `Expected HTTP ${expectedStatus}, got ${res.status} with body ${JSON.stringify(res.body)}`
  );
  assert.ok(res.body && typeof res.body === 'object', 'Error response body must be a JSON object');
  const obj = res.body as Record<string, unknown>;
  assert.equal(typeof obj.error, 'string', 'Error response must contain string .error');
  assert.ok((obj.error as string).length > 0, 'Error message must be non-empty');
  if (options?.code !== undefined) {
    assert.equal(obj.code, options.code);
  }
  if (options?.messageIncludes !== undefined) {
    if (typeof options.messageIncludes === 'string') {
      assert.ok(
        (obj.error as string).toLowerCase().includes(options.messageIncludes.toLowerCase()),
        `Expected error "${obj.error}" to include "${options.messageIncludes}"`
      );
    } else {
      assert.match(obj.error as string, options.messageIncludes);
    }
  }
}

export function assertMaskedId(idType: string, maskedValue: string): void {
  if (idType === 'Aadhaar') {
    assert.doesNotMatch(maskedValue.replace(/[\s-]/g, ''), /^\d{12}$/, 'Full 12-digit Aadhaar must never be stored');
    assert.match(maskedValue, /^[xX*]{4}[- ]?[xX*]{4}[- ]?\d{4}$/);
  }
}

export function assertNoSecretLeak(payload: unknown, secrets: string[]): void {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  for (const secret of secrets) {
    if (!secret) continue;
    assert.ok(!serialized.includes(secret), `Secret value leaked in response payload`);
  }
}
