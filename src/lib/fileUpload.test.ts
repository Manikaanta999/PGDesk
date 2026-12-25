import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, downloadAuthorizedFile } from './api.ts';
import {
  deleteUploadedFile,
  UploadCancelledError,
  uploadFileWithProgress,
} from './fileUpload.ts';
import {
  compressImageFile,
  computeTargetDimensions,
  IMAGE_COMPRESSION_PROFILES,
  replaceFilenameExtensionForMime,
} from './imageCompression.ts';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeTestFile(
  name = 'photo.png',
  bytes: Uint8Array = PNG_BYTES,
  type = 'image/png'
): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy.buffer], name, { type });
}

interface RecordedXhr {
  method: string;
  url: string;
  async: boolean;
  withCredentials: boolean;
  headers: Record<string, string>;
  body: unknown;
  aborted: boolean;
}

function withMockEnvironment<T>(
  opts: {
    fetchImpl: typeof globalThis.fetch;
    xhrBehavior?: (xhr: MockXhrInstance, recorded: RecordedXhr) => void;
  },
  fn: (recordedXhrs: RecordedXhr[]) => Promise<T>
): Promise<T> {
  const originalFetch = globalThis.fetch;
  const originalXhr = (globalThis as any).XMLHttpRequest;
  const recordedXhrs: RecordedXhr[] = [];

  class MockXhr {
    status = 200;
    responseText = '';
    withCredentials = false;
    upload: { onprogress: ((ev: ProgressEvent) => void) | null } = { onprogress: null };
    onload: ((ev: ProgressEvent) => void) | null = null;
    onerror: ((ev: ProgressEvent) => void) | null = null;
    ontimeout: ((ev: ProgressEvent) => void) | null = null;
    onabort: ((ev: ProgressEvent) => void) | null = null;
    private record: RecordedXhr = {
      method: '',
      url: '',
      async: true,
      withCredentials: false,
      headers: {},
      body: null,
      aborted: false,
    };

    open(method: string, url: string, async = true) {
      this.record.method = method;
      this.record.url = url;
      this.record.async = async;
    }

    setRequestHeader(name: string, value: string) {
      this.record.headers[name] = value;
    }

    abort() {
      this.record.aborted = true;
      this.onabort?.({} as ProgressEvent);
    }

    send(body?: unknown) {
      this.record.withCredentials = this.withCredentials;
      this.record.body = body;
      recordedXhrs.push(this.record);
      if (opts.xhrBehavior) {
        opts.xhrBehavior(this as unknown as MockXhrInstance, this.record);
      } else {
        this.upload.onprogress?.({
          lengthComputable: true,
          loaded: 50,
          total: 100,
        } as ProgressEvent);
        this.onload?.({} as ProgressEvent);
      }
    }
  }

  globalThis.fetch = opts.fetchImpl;
  (globalThis as any).XMLHttpRequest = MockXhr;

  return fn(recordedXhrs).finally(() => {
    globalThis.fetch = originalFetch;
    if (originalXhr === undefined) {
      delete (globalThis as any).XMLHttpRequest;
    } else {
      (globalThis as any).XMLHttpRequest = originalXhr;
    }
  });
}

type MockXhrInstance = {
  status: number;
  responseText: string;
  withCredentials: boolean;
  upload: { onprogress: ((ev: ProgressEvent) => void) | null };
  onload: ((ev: ProgressEvent) => void) | null;
  onerror: ((ev: ProgressEvent) => void) | null;
  ontimeout: ((ev: ProgressEvent) => void) | null;
  onabort: ((ev: ProgressEvent) => void) | null;
  abort: () => void;
};

test('uploadFileWithProgress rejects >5MB and bad extension client-side without hitting network', async () => {
  let fetchCalls = 0;

  await withMockEnvironment(
    {
      fetchImpl: (async () => {
        fetchCalls += 1;
        return new Response('{}', { status: 200 });
      }) as typeof globalThis.fetch,
    },
    async (xhrs) => {
      const oversized = makeTestFile('big.png', new Uint8Array(5 * 1024 * 1024 + 1), 'image/png');
      await assert.rejects(
        uploadFileWithProgress({ file: oversized, category: 'PROFILE_AVATAR' }),
        /5 MB/
      );

      const badExt = makeTestFile('script.exe', PNG_BYTES, 'application/octet-stream');
      await assert.rejects(
        uploadFileWithProgress({ file: badExt, category: 'KYC_DOCUMENT' }),
        /Unsupported file type/
      );

      const svgAvatar = makeTestFile('avatar.svg', PNG_BYTES, 'image/svg+xml');
      await assert.rejects(
        uploadFileWithProgress({ file: svgAvatar, category: 'PROFILE_AVATAR' }),
        /Unsupported file type/
      );

      assert.equal(fetchCalls, 0);
      assert.equal(xhrs.length, 0);
    }
  );
});

test('uploadFileWithProgress completes presign -> XHR PUT (withCredentials=false, no Authorization) -> confirm with progress', async () => {
  const fetchCalls: Array<{ url: string; method: string; body: unknown }> = [];
  const progressValues: number[] = [];
  const pendingIds: number[] = [];

  await withMockEnvironment(
    {
      fetchImpl: (async (input, init) => {
        const url = String(input);
        const method = init?.method || 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        fetchCalls.push({ url, method, body });

        if (url === '/api/files/presign') {
          return new Response(
            JSON.stringify({
              fileId: 101,
              uploadUrl: 'https://r2.example.test/signed-put',
              method: 'PUT',
              headers: { 'Content-Type': 'image/png' },
              key: 'org/1/kyc_document/abc-id.png',
              expiresAt: '2026-11-27T12:00:00.000Z',
            }),
            { status: 201, headers: { 'content-type': 'application/json' } }
          );
        }

        if (url === '/api/files/confirm') {
          return new Response(
            JSON.stringify({
              file: {
                id: 101,
                url: '/api/files/101',
                fileName: 'id_scan.png',
                mimeType: 'image/png',
                sizeBytes: PNG_BYTES.length,
                provider: 'r2',
                status: 'READY',
                category: 'KYC_DOCUMENT',
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }

        throw new Error(`Unexpected fetch: ${method} ${url}`);
      }) as typeof globalThis.fetch,
      xhrBehavior: (xhr) => {
        xhr.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 } as ProgressEvent);
        xhr.upload.onprogress?.({ lengthComputable: true, loaded: 10, total: 10 } as ProgressEvent);
        xhr.status = 200;
        xhr.onload?.({} as ProgressEvent);
      },
    },
    async (xhrs) => {
      const result = await uploadFileWithProgress({
        file: makeTestFile('id scan.png'),
        category: 'KYC_DOCUMENT',
        onProgress: (pct) => progressValues.push(pct),
        onPendingFileId: (id) => pendingIds.push(id),
      });

      assert.equal(result.id, 101);
      assert.equal(result.url, '/api/files/101');
      assert.equal(result.provider, 'r2');
      assert.deepEqual(pendingIds, [101]);
      assert.deepEqual(
        fetchCalls.map((c) => `${c.method} ${c.url}`),
        ['POST /api/files/presign', 'POST /api/files/confirm']
      );
      assert.deepEqual(fetchCalls[0].body, {
        fileName: 'id_scan.png',
        mimeType: 'image/png',
        sizeBytes: PNG_BYTES.length,
        category: 'KYC_DOCUMENT',
      });
      assert.deepEqual(fetchCalls[1].body, { fileId: 101 });

      assert.equal(xhrs.length, 1);
      assert.equal(xhrs[0].method, 'PUT');
      assert.equal(xhrs[0].url, 'https://r2.example.test/signed-put');
      assert.equal(xhrs[0].withCredentials, false);
      const headerNames = Object.keys(xhrs[0].headers).map((h) => h.toLowerCase());
      assert.equal(headerNames.includes('authorization'), false);
      assert.equal(xhrs[0].headers['Content-Type'], 'image/png');
      assert.deepEqual(progressValues, [45, 90, 90, 95, 100]);
    }
  );
});

test('uploadFileWithProgress falls back to POST /api/files/upload when presign returns 501 fallback', async () => {
  const progressValues: number[] = [];

  await withMockEnvironment(
    {
      fetchImpl: (async (input) => {
        if (String(input) === '/api/files/presign') {
          return new Response(
            JSON.stringify({
              fallback: true,
              code: 'PRESIGN_UNSUPPORTED',
              error: 'Presigned uploads require R2 or S3 storage provider.',
            }),
            { status: 501, headers: { 'content-type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected fetch: ${String(input)}`);
      }) as typeof globalThis.fetch,
      xhrBehavior: (xhr) => {
        xhr.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 } as ProgressEvent);
        xhr.status = 201;
        xhr.responseText = JSON.stringify({
          file: {
            id: 202,
            url: '/api/files/202',
            fileName: 'receipt.png',
            mimeType: 'image/png',
            sizeBytes: PNG_BYTES.length,
            provider: 'local_db',
            status: 'READY',
            category: 'PAYMENT_PROOF',
          },
        });
        xhr.onload?.({} as ProgressEvent);
      },
    },
    async (xhrs) => {
      const result = await uploadFileWithProgress({
        file: makeTestFile('receipt.png'),
        category: 'PAYMENT_PROOF',
        onProgress: (pct) => progressValues.push(pct),
      });

      assert.equal(result.id, 202);
      assert.equal(result.provider, 'local_db');
      assert.equal(xhrs.length, 1);
      assert.equal(xhrs[0].method, 'POST');
      assert.equal(xhrs[0].url, '/api/files/upload');
      assert.equal(xhrs[0].withCredentials, true);
      assert.equal(xhrs[0].headers['Content-Type'], 'application/json');
      const sentPayload = JSON.parse(String(xhrs[0].body)) as Record<string, unknown>;
      assert.equal(sentPayload.fileName, 'receipt.png');
      assert.equal(sentPayload.mimeType, 'image/png');
      assert.equal(sentPayload.folder, 'receipts');
      assert.equal(sentPayload.category, 'PAYMENT_PROOF');
      assert.match(String(sentPayload.base64Data), /^data:image\/png;base64,/);
      assert.deepEqual(progressValues, [50, 100]);
    }
  );
});

test('uploadFileWithProgress throws without fallback on 402 and 403 presign errors', async () => {
  for (const status of [402, 403]) {
    await withMockEnvironment(
      {
        fetchImpl: (async () =>
          new Response(JSON.stringify({ error: `Blocked (${status})` }), {
            status,
            headers: { 'content-type': 'application/json' },
          })) as typeof globalThis.fetch,
      },
      async (xhrs) => {
        await assert.rejects(
          uploadFileWithProgress({ file: makeTestFile('proof.png'), category: 'PAYMENT_PROOF' }),
          (err: unknown) => err instanceof ApiError && err.status === status
        );
        assert.equal(xhrs.length, 0);
      }
    );
  }
});

test('uploadFileWithProgress fires DELETE /api/files/:id cleanup on XHR failure, abort, and /confirm failure without masking original error', async () => {
  // 1. XHR error
  {
    const deletedIds: string[] = [];
    await withMockEnvironment(
      {
        fetchImpl: (async (input, init) => {
          const url = String(input);
          if (url === '/api/files/presign') {
            return new Response(
              JSON.stringify({
                fileId: 301,
                uploadUrl: 'https://r2.example.test/put-301',
                method: 'PUT',
                headers: { 'Content-Type': 'image/png' },
              }),
              { status: 201, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url === '/api/files/301' && init?.method === 'DELETE') {
            deletedIds.push(url);
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          throw new Error(`Unexpected fetch: ${url}`);
        }) as typeof globalThis.fetch,
        xhrBehavior: (xhr) => {
          xhr.onerror?.({} as ProgressEvent);
        },
      },
      async () => {
        await assert.rejects(
          uploadFileWithProgress({ file: makeTestFile('a.png'), category: 'COMPLAINT_PHOTO' }),
          /Could not reach file storage/
        );
        assert.deepEqual(deletedIds, ['/api/files/301']);
      }
    );
  }

  // 2. XHR abort -> UploadCancelledError + cleanup
  {
    const deletedIds: string[] = [];
    let abortFn: (() => void) | undefined;
    await withMockEnvironment(
      {
        fetchImpl: (async (input, init) => {
          const url = String(input);
          if (url === '/api/files/presign') {
            return new Response(
              JSON.stringify({
                fileId: 302,
                uploadUrl: 'https://r2.example.test/put-302',
                method: 'PUT',
                headers: { 'Content-Type': 'image/png' },
              }),
              { status: 201, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url === '/api/files/302' && init?.method === 'DELETE') {
            deletedIds.push(url);
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          }
          throw new Error(`Unexpected fetch: ${url}`);
        }) as typeof globalThis.fetch,
        xhrBehavior: () => {
          abortFn?.();
        },
      },
      async () => {
        await assert.rejects(
          uploadFileWithProgress({
            file: makeTestFile('b.png'),
            category: 'COMPLAINT_PHOTO',
            registerAbort: (fn) => {
              abortFn = fn;
            },
          }),
          (err: unknown) => err instanceof UploadCancelledError
        );
        assert.deepEqual(deletedIds, ['/api/files/302']);
      }
    );
  }

  // 3. /confirm failure -> DELETE cleanup, preserves /confirm error
  {
    const deletedIds: string[] = [];
    await withMockEnvironment(
      {
        fetchImpl: (async (input, init) => {
          const url = String(input);
          if (url === '/api/files/presign') {
            return new Response(
              JSON.stringify({
                fileId: 303,
                uploadUrl: 'https://r2.example.test/put-303',
                method: 'PUT',
                headers: { 'Content-Type': 'image/png' },
              }),
              { status: 201, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url === '/api/files/confirm') {
            return new Response(JSON.stringify({ error: 'Upload window expired.' }), {
              status: 410,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (url === '/api/files/303' && init?.method === 'DELETE') {
            deletedIds.push(url);
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          }
          throw new Error(`Unexpected fetch: ${url}`);
        }) as typeof globalThis.fetch,
      },
      async () => {
        await assert.rejects(
          uploadFileWithProgress({ file: makeTestFile('c.png'), category: 'COMPLAINT_PHOTO' }),
          (err: unknown) =>
            err instanceof ApiError && err.status === 410 && /Upload window expired/.test(err.message)
        );
        assert.deepEqual(deletedIds, ['/api/files/303']);
      }
    );
  }
});

test('deleteUploadedFile ignores 404 and forwards keepalive option', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method?: string; keepalive?: boolean }> = [];

  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), method: init?.method, keepalive: init?.keepalive });
    if (String(input).endsWith('/404')) {
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof globalThis.fetch;

  try {
    await deleteUploadedFile(404, { keepalive: true });
    await deleteUploadedFile(15);
    assert.deepEqual(calls, [
      { url: '/api/files/404', method: 'DELETE', keepalive: true },
      { url: '/api/files/15', method: 'DELETE', keepalive: undefined },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('downloadAuthorizedFile handles ?format=json R2 signed URL (credentials: omit, no Authorization), CORS fallback to ?stream=1, and missing extension inference', async () => {
  const originalFetch = globalThis.fetch;
  const originalDocument = (globalThis as any).document;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  const createdAnchors: Array<{ href: string; download: string; clicked: boolean; removed: boolean }> = [];
  (globalThis as any).document = {
    createElement: () => {
      const anchor = {
        href: '',
        download: '',
        clicked: false,
        removed: false,
        click() {
          this.clicked = true;
        },
        remove() {
          this.removed = true;
        },
      };
      createdAnchors.push(anchor);
      return anchor;
    },
    body: {
      appendChild: () => undefined,
    },
  };
  URL.createObjectURL = () => 'blob:mock-url';
  URL.revokeObjectURL = () => undefined;

  try {
    // 1. Direct R2 presigned GET succeeds with credentials: 'omit' and no Authorization header + extension inference
    const calls1: Array<{ url: string; credentials?: RequestCredentials; authHeader: string | null }> = [];
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls1.push({
        url,
        credentials: init?.credentials,
        authHeader: headers.get('Authorization'),
      });
      if (url === '/api/files/1?format=json') {
        return new Response(
          JSON.stringify({
            mode: 'redirect',
            url: 'https://r2.example.test/signed-get-1',
            fileName: 'aadhaar.pdf',
            mimeType: 'application/pdf',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://r2.example.test/signed-get-1') {
        return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof globalThis.fetch;

    await downloadAuthorizedFile('/api/files/1', 'alice-kyc');
    assert.deepEqual(calls1, [
      { url: '/api/files/1?format=json', credentials: 'include', authHeader: null },
      { url: 'https://r2.example.test/signed-get-1', credentials: 'omit', authHeader: null },
    ]);
    assert.equal(createdAnchors[0].download, 'alice-kyc.pdf');
    assert.equal(createdAnchors[0].clicked, true);

    // 2. Presigned GET fails with CORS error -> falls back to /api/files/1?stream=1
    const calls2: Array<{ url: string; credentials?: RequestCredentials }> = [];
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      calls2.push({ url, credentials: init?.credentials });
      if (url === '/api/files/1?format=json') {
        return new Response(
          JSON.stringify({
            mode: 'redirect',
            url: 'https://r2.example.test/cors-blocked',
            fileName: 'id.jpg',
            mimeType: 'image/jpeg',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://r2.example.test/cors-blocked') {
        throw new TypeError('CORS blocked');
      }
      if (url === '/api/files/1?stream=1') {
        return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof globalThis.fetch;

    await downloadAuthorizedFile('/api/files/1', 'bob-kyc');
    assert.deepEqual(calls2, [
      { url: '/api/files/1?format=json', credentials: 'include' },
      { url: 'https://r2.example.test/cors-blocked', credentials: 'omit' },
      { url: '/api/files/1?stream=1', credentials: 'include' },
    ]);
    assert.equal(createdAnchors[1].download, 'bob-kyc.jpg');

    // 3. Non-/api/files/* downloads remain untouched
    const calls3: string[] = [];
    globalThis.fetch = (async (input) => {
      calls3.push(String(input));
      return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    }) as typeof globalThis.fetch;

    await downloadAuthorizedFile('/api/tenant/invoices/5/receipt.pdf', 'INV-005.pdf');
    assert.deepEqual(calls3, ['/api/tenant/invoices/5/receipt.pdf']);
    assert.equal(createdAnchors[2].download, 'INV-005.pdf');

    // 4. Dot-containing stems without known file extension (e.g., Dr.Roy, v1.0) receive inferred extension, while known extensions remain intact
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url === '/api/files/5?format=json') {
        return new Response(
          JSON.stringify({
            mode: 'stream',
            url: null,
            fileName: 'kyc.pdf',
            mimeType: 'application/pdf',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === '/api/files/5') {
        return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      }
      if (url === '/api/files/6?format=json') {
        return new Response(
          JSON.stringify({
            mode: 'stream',
            url: null,
            fileName: 'img.png',
            mimeType: 'image/png',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === '/api/files/6') {
        return new Response(PNG_BYTES, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof globalThis.fetch;

    await downloadAuthorizedFile('/api/files/5', 'Dr.Roy');
    assert.equal(createdAnchors[3].download, 'Dr.Roy.pdf');

    await downloadAuthorizedFile('/api/files/6', 'v1.0');
    assert.equal(createdAnchors[4].download, 'v1.0.png');

    await downloadAuthorizedFile('/api/files/5', 'alice.pdf');
    assert.equal(createdAnchors[5].download, 'alice.pdf');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalDocument === undefined) {
      delete (globalThis as any).document;
    } else {
      (globalThis as any).document = originalDocument;
    }
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  }
});

test('imageCompression helpers scale dimensions proportionally and align extensions with output MIME', () => {
  assert.deepEqual(computeTargetDimensions(4000, 3000, 1600), {
    width: 1600,
    height: 1200,
    scaled: true,
  });
  assert.deepEqual(computeTargetDimensions(800, 600, 1600), {
    width: 800,
    height: 600,
    scaled: false,
  });
  assert.equal(replaceFilenameExtensionForMime('IMG_1024.PNG', 'image/webp'), 'IMG_1024.webp');
  assert.equal(replaceFilenameExtensionForMime('receipt.png', 'image/jpeg'), 'receipt.jpg');
});

test('compressImageFile skips non-images/tiny files and compresses multi-MB photos down into KB budget with WebP or JPEG fallback', async () => {
  // 1. PDFs and videos bypass image compression
  const pdfFile = makeTestFile('aadhaar.pdf', new Uint8Array(400 * 1024), 'application/pdf');
  const pdfOut = await compressImageFile(pdfFile, 'KYC_DOCUMENT', {
    isBrowserSupported: () => true,
  });
  assert.equal(pdfOut.compressed, false);
  assert.equal(pdfOut.file, pdfFile);

  // 2. Tiny images already under skipBelowBytes without oversized dimensions remain untouched
  const tinyFile = makeTestFile('avatar.png', new Uint8Array(12 * 1024), 'image/png');
  const tinyOut = await compressImageFile(tinyFile, 'PROFILE_AVATAR', {
    isBrowserSupported: () => true,
    decodeImage: async () => ({ width: 320, height: 320, raw: {} as CanvasImageSource }),
  });
  assert.equal(tinyOut.compressed, false);
  assert.equal(tinyOut.finalBytes, 12 * 1024);

  // 3. Large 2.4 MB hostel photo steps down quality/dimensions until <= 220 KB WebP
  const largeHostelPhoto = makeTestFile(
    'front_view.PNG',
    new Uint8Array(2_400 * 1024),
    'image/png'
  );
  const renderCalls: Array<{ width: number; height: number; mimeType: string; quality: number }> = [];
  const compressedHostel = await compressImageFile(largeHostelPhoto, 'PROPERTY_IMAGE', {
    isBrowserSupported: () => true,
    decodeImage: async () => ({ width: 4000, height: 3000, raw: {} as CanvasImageSource }),
    renderToBlob: async ({ width, height, mimeType, quality }) => {
      renderCalls.push({ width, height, mimeType, quality });
      // Simulate first step (0.84) still 340 KB, second step (0.72) -> 165 KB (< 220 KB)
      const bytes = quality >= 0.8 ? 340 * 1024 : 165 * 1024;
      return new Blob([new Uint8Array(bytes)], { type: mimeType });
    },
  });
  assert.equal(compressedHostel.compressed, true);
  assert.equal(compressedHostel.originalBytes, 2_400 * 1024);
  assert.equal(compressedHostel.finalBytes, 165 * 1024);
  assert.ok(compressedHostel.finalBytes <= IMAGE_COMPRESSION_PROFILES.PROPERTY_IMAGE.targetMaxBytes);
  assert.equal(compressedHostel.file.name, 'front_view.webp');
  assert.equal(compressedHostel.file.type, 'image/webp');
  assert.equal(renderCalls[0]!.width, 1600);
  assert.equal(renderCalls[0]!.height, 1200);

  // 4. Browser without WebP encoder (toBlob falls back to PNG) automatically switches to JPEG
  const safariPhoto = makeTestFile('upi.png', new Uint8Array(900 * 1024), 'image/png');
  const jpegFallback = await compressImageFile(safariPhoto, 'PAYMENT_PROOF', {
    isBrowserSupported: () => true,
    decodeImage: async () => ({ width: 1440, height: 2560, raw: {} as CanvasImageSource }),
    renderToBlob: async ({ mimeType }) => {
      if (mimeType === 'image/webp') {
        return new Blob([new Uint8Array(800 * 1024)], { type: 'image/png' });
      }
      return new Blob([new Uint8Array(130 * 1024)], { type: 'image/jpeg' });
    },
  });
  assert.equal(jpegFallback.compressed, true);
  assert.equal(jpegFallback.file.type, 'image/jpeg');
  assert.equal(jpegFallback.file.name, 'upi.jpg');
  assert.equal(jpegFallback.finalBytes, 130 * 1024);
});

test('uploadFileWithProgress sends compressed KB size and aligned extension to presign and PUT', async () => {
  const presignBodies: Array<Record<string, unknown>> = [];
  const rawBigPhoto = makeTestFile('room-tour.png', new Uint8Array(3 * 1024 * 1024), 'image/png');
  const smallWebpFile = new File([new Uint8Array(140 * 1024)], 'room-tour.webp', {
    type: 'image/webp',
  });

  await withMockEnvironment(
    {
      fetchImpl: (async (input, init) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        if (url === '/api/files/presign') {
          presignBodies.push(body);
          return new Response(
            JSON.stringify({
              fileId: 412,
              uploadUrl: 'https://s3.ap-south-1.amazonaws.com/bucket/org/1/property_image/room-tour.webp',
              method: 'PUT',
              headers: { 'Content-Type': 'image/webp' },
              key: 'org/1/property_image/room-tour.webp',
            }),
            { status: 201, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url === '/api/files/confirm') {
          return new Response(
            JSON.stringify({
              file: {
                id: 412,
                url: '/api/files/412',
                fileName: 'room-tour.webp',
                mimeType: 'image/webp',
                sizeBytes: 140 * 1024,
                provider: 's3',
                status: 'READY',
                category: 'PROPERTY_IMAGE',
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as typeof globalThis.fetch,
      xhrBehavior: (xhr) => {
        xhr.status = 200;
        xhr.onload?.({} as ProgressEvent);
      },
    },
    async (xhrs) => {
      const result = await uploadFileWithProgress({
        file: rawBigPhoto,
        category: 'PROPERTY_IMAGE',
        compressImage: async () => ({
          file: smallWebpFile,
          compressed: true,
          originalBytes: rawBigPhoto.size,
          finalBytes: smallWebpFile.size,
        }),
      });
      assert.equal(result.sizeBytes, 140 * 1024);
      assert.equal(result.fileName, 'room-tour.webp');
      assert.deepEqual(presignBodies[0], {
        fileName: 'room-tour.webp',
        mimeType: 'image/webp',
        sizeBytes: 140 * 1024,
        category: 'PROPERTY_IMAGE',
      });
      assert.equal((xhrs[0].body as File).size, 140 * 1024);
    }
  );
});
