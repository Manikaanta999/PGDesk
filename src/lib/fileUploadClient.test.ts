import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FileUploadField } from '../components/FileUploadField.tsx';
import { ApiError } from './api.ts';
import {
  confirmUploadedFile,
  createUploadReservation,
  deleteUploadedFile,
  getAttachmentRemovalDisposition,
  getReplacementCleanupPlan,
  getReplacedPersistedFileIds,
  hasActiveUploadReservation,
  getUncommittedUploadedFileIds,
  getUploadFailurePolicy,
  getUploadedFileId,
  processFilesSequentially,
  requestPresignedUpload,
  runUploadExclusive,
  settleUploadReservationAfterParentFailure,
  shouldCleanupUploadAfterParentFailure,
  shouldDeleteUploadedFile,
  uploadPresignedFile,
  putFileToPresignedUrl,
  type FileUploadRequest,
  type PresignedUpload,
} from './fileUploadClient.ts';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function createFile(name = 'proof.png', bytes: Uint8Array = PNG_BYTES, type = 'image/png'): File {
  const fileBytes = new Uint8Array(bytes.byteLength);
  fileBytes.set(bytes);
  return new File([fileBytes.buffer], name, { type });
}

function createUploadTicket(fileId = 42): PresignedUpload {
  return {
    fileId,
    uploadUrl: 'https://storage.example.test/signed-upload',
    method: 'PUT',
    headers: { 'Content-Type': 'image/png' },
    expiresAt: '2026-11-27T00:00:00.000Z',
  };
}

function createConfirmedFile(fileId = 42) {
  return {
    file: {
      id: fileId,
      url: `/api/files/${fileId}`,
      fileName: 'proof.png',
      mimeType: 'image/png',
      sizeBytes: PNG_BYTES.length,
      status: 'READY' as const,
      category: 'PAYMENT_PROOF' as const,
    },
  };
}

function createRequest(
  handler: <T>(url: string, options?: RequestInit) => T | Promise<T>
): FileUploadRequest {
  return async <T>(url: string, options?: RequestInit) => handler<T>(url, options) as Promise<T>;
}

function createXhrFactory(status = 200, onSend?: (xhr: XMLHttpRequest) => void): () => XMLHttpRequest {
  interface FakeXhr {
    status: number;
    timeout: number;
    upload: { onprogress: ((event: ProgressEvent) => void) | null };
    open: (method: string, url: string, async?: boolean) => void;
    setRequestHeader: (name: string, value: string) => void;
    send: (file?: XMLHttpRequestBodyInit | Document | null) => void;
    abort: () => void;
    onload: ((event: ProgressEvent) => void) | null;
    onerror: ((event: ProgressEvent) => void) | null;
    ontimeout: ((event: ProgressEvent) => void) | null;
    onabort: ((event: ProgressEvent) => void) | null;
  }
  const xhr: FakeXhr = {
    status,
    timeout: 0,
    upload: { onprogress: null },
    open: (_method: string, _url: string, _async?: boolean) => undefined,
    setRequestHeader: (_name: string, _value: string) => undefined,
    abort: () => {
      xhr.onabort?.({} as ProgressEvent);
    },
    send: (_file?: XMLHttpRequestBodyInit | Document | null) => {
      onSend?.(xhr as unknown as XMLHttpRequest);
      if (xhr.onabort === null) return;
      if (xhr.upload.onprogress) {
        xhr.upload.onprogress({ lengthComputable: true, loaded: PNG_BYTES.length, total: PNG_BYTES.length } as ProgressEvent);
      }
      xhr.onload?.({} as ProgressEvent);
    },
    onload: null,
    onerror: null,
    ontimeout: null,
    onabort: null,
  };
  return () => xhr as unknown as XMLHttpRequest;
}

test('presign validates supported files and sends only the backend metadata contract', async () => {
  let requestBody: Record<string, unknown> | undefined;
  const controller = new AbortController();
  let requestSignal: AbortSignal | null = null;
  const request = createRequest(async <T>(url: string, options?: RequestInit) => {
    assert.equal(url, '/api/files/presign');
    assert.equal(options?.method, 'POST');
    requestSignal = options?.signal as AbortSignal;
    requestBody = JSON.parse(String(options?.body)) as Record<string, unknown>;
    return createUploadTicket() as T;
  });

  const ticket = await requestPresignedUpload(createFile(), 'PAYMENT_PROOF', request, controller.signal);
  assert.equal(ticket.fileId, 42);
  assert.equal(requestSignal, controller.signal);
  assert.deepEqual(requestBody, {
    fileName: 'proof.png',
    mimeType: 'image/png',
    sizeBytes: PNG_BYTES.length,
    category: 'PAYMENT_PROOF',
  });
});

test('rejects invalid types and oversized files before making a request', async () => {
  let requests = 0;
  const request = createRequest(async <T>() => {
    requests += 1;
    return createUploadTicket() as T;
  });

  await assert.rejects(
    requestPresignedUpload(createFile('bad.svg', PNG_BYTES, 'image/svg+xml'), 'PROFILE_AVATAR', request),
    /Unsupported file type|not allowed/
  );
  await assert.rejects(
    requestPresignedUpload(createFile('large.png', new Uint8Array(5 * 1024 * 1024 + 1)), 'OTHER', request),
    /size exceeds/
  );
  assert.equal(requests, 0);
});

test('successful upload performs direct PUT with returned headers then confirms before returning', async () => {
  const calls: string[] = [];
  const progress: number[] = [];
  const request = createRequest(async <T>(url: string, options?: RequestInit) => {
    calls.push(`${options?.method ?? 'GET'} ${url}`);
    return (url.endsWith('/presign') ? createUploadTicket() : createConfirmedFile()) as T;
  });

  const file = await uploadPresignedFile(
    createFile(),
    'PAYMENT_PROOF',
    (value) => progress.push(value),
    { request, createXhr: createXhrFactory() }
  );
  assert.equal(file.status, 'READY');
  assert.deepEqual(calls, ['POST /api/files/presign', 'POST /api/files/confirm']);
  assert.deepEqual(progress, [100, 100]);
});

test('presigned PUT failure does not confirm the upload', async () => {
  let confirmationRequested = false;
  const request = createRequest(async <T>(url: string) => {
    if (url.endsWith('/confirm')) confirmationRequested = true;
    return createUploadTicket() as T;
  });

  await assert.rejects(
    uploadPresignedFile(createFile(), 'PAYMENT_PROOF', () => undefined, {
      request,
      createXhr: createXhrFactory(403),
    }),
    /Storage upload failed \(403\)/
  );
  assert.equal(confirmationRequested, false);
});

test('abort signal cancels an in-flight direct PUT and rejects its promise', async () => {
  const controller = new AbortController();
  const xhr = createXhrFactory(200, () => controller.abort())();

  await assert.rejects(
    putFileToPresignedUrl(
      createFile(),
      createUploadTicket(),
      () => undefined,
      () => xhr,
      controller.signal
    ),
    /File upload was cancelled/
  );
});

test('confirmation failure leaves the upload retryable with the same file ID', async () => {
  const confirmationIds: number[] = [];
  const request = createRequest(async <T>(url: string, options?: RequestInit) => {
    if (url.endsWith('/presign')) return createUploadTicket() as T;
    const body = JSON.parse(String(options?.body)) as { fileId: number };
    confirmationIds.push(body.fileId);
    if (confirmationIds.length === 1) throw new Error('Temporary confirmation failure');
    return createConfirmedFile(body.fileId) as T;
  });

  await assert.rejects(
    uploadPresignedFile(createFile(), 'PAYMENT_PROOF', () => undefined, {
      request,
      createXhr: createXhrFactory(),
    }),
    /Temporary confirmation failure/
  );
  const confirmed = await confirmUploadedFile(42, request);
  assert.equal(confirmed.url, '/api/files/42');
  assert.deepEqual(confirmationIds, [42, 42]);
});

test('a retry starts a fresh presign/PUT/confirm lifecycle after an upload transport failure', async () => {
  let presigns = 0;
  let confirmations = 0;
  const request = createRequest(async <T>(url: string, options?: RequestInit) => {
    if (url.endsWith('/presign')) return createUploadTicket(++presigns) as T;
    confirmations += 1;
    const body = JSON.parse(String(options?.body)) as { fileId: number };
    return createConfirmedFile(body.fileId) as T;
  });
  let xhrCalls = 0;

  await assert.rejects(
    uploadPresignedFile(createFile(), 'PAYMENT_PROOF', () => undefined, {
      request,
      createXhr: () => createXhrFactory(500)(),
    }),
    /Storage upload failed/
  );
  const retried = await uploadPresignedFile(createFile(), 'PAYMENT_PROOF', () => undefined, {
    request,
    createXhr: () => {
      xhrCalls += 1;
      return createXhrFactory()();
    },
  });

  assert.equal(retried.status, 'READY');
  assert.equal(presigns, 2);
  assert.equal(confirmations, 1);
  assert.equal(xhrCalls, 1);
});

test('deletion targets only the authorized file ID endpoint', async () => {
  let requestedUrl = '';
  let requestedMethod = '';
  const request = createRequest(async <T>(url: string, options?: RequestInit) => {
    requestedUrl = url;
    requestedMethod = String(options?.method);
    return { ok: true } as T;
  });

  await deleteUploadedFile(73, request);
  assert.equal(requestedUrl, '/api/files/73');
  assert.equal(requestedMethod, 'DELETE');
  assert.equal(getUploadedFileId('/api/files/73'), 73);
  assert.equal(getUploadedFileId('https://files.example.test/api/files/73'), null);
  assert.equal(shouldDeleteUploadedFile('/api/files/73'), true);
  assert.equal(shouldDeleteUploadedFile('/api/files/73', ['/api/files/73']), false);
  assert.equal(shouldDeleteUploadedFile('https://files.example.test/api/files/73'), false);
});

test('cleanup selects only uncommitted owned files and replaced persisted files', () => {
  assert.deepEqual(
    getUncommittedUploadedFileIds(['/api/files/10', '/api/files/11'], ['/api/files/11']),
    [10]
  );
  assert.deepEqual(
    getReplacedPersistedFileIds(['/api/files/20', '/api/files/21'], ['/api/files/21']),
    [20]
  );
});

test('removing a committed or persisted attachment defers deletion until save commit', () => {
  assert.equal(
    getAttachmentRemovalDisposition('/api/files/30', ['/api/files/30'], ['/api/files/30'], []),
    'defer-delete'
  );
  assert.equal(
    getAttachmentRemovalDisposition('/api/files/31', [], [], ['/api/files/31']),
    'defer-delete'
  );
  assert.equal(
    getAttachmentRemovalDisposition('/api/files/32', ['/api/files/32'], [], []),
    'delete-now'
  );
});

test('successful parent-save reservation commits new uploads then deletes removed old attachments', async () => {
  const committed = new Set<string>();
  const reserved = new Set<string>(['/api/files/40']);
  const deleted: string[] = [];
  const lease = createUploadReservation({
    newUrls: ['/api/files/40'],
    previousUrls: ['/api/files/39'],
    markCommitted: (url) => committed.add(url),
    release: (url) => reserved.delete(url),
    deletePrevious: async (url) => {
      deleted.push(url);
    },
  });

  assert.equal(await lease.commit(), false);
  assert.deepEqual([...committed], ['/api/files/40']);
  assert.deepEqual([...reserved], []);
  assert.deepEqual(deleted, ['/api/files/39']);
});

test('failed parent save rollback preserves previous files and releases new upload reservations', () => {
  const reserved = new Set<string>(['/api/files/50']);
  const deleted: string[] = [];
  const lease = createUploadReservation({
    newUrls: ['/api/files/50'],
    previousUrls: ['/api/files/49'],
    markCommitted: () => undefined,
    release: (url) => reserved.delete(url),
    deletePrevious: async (url) => {
      deleted.push(url);
    },
  });

  lease.rollback();
  assert.deepEqual([...reserved], []);
  assert.deepEqual(deleted, []);
});

test('safe rejected saves clean new uploads only after unmount, never previous attachments', async () => {
  const reserved = new Set<string>(['/api/files/55']);
  const deleted: string[] = [];
  let mounted = false;
  const lease = createUploadReservation({
    newUrls: ['/api/files/55'],
    previousUrls: ['/api/files/54'],
    markCommitted: () => undefined,
    release: (url) => reserved.delete(url),
    deleteNew: async (url) => {
      if (mounted) return;
      deleted.push(url);
    },
    deletePrevious: async (url) => {
      deleted.push(url);
    },
  });

  assert.equal(shouldCleanupUploadAfterParentFailure(new ApiError('Rejected', 400)), true);
  assert.equal(shouldCleanupUploadAfterParentFailure(new ApiError('Network failure', 0)), false);
  assert.equal(
    await lease.rollback(shouldCleanupUploadAfterParentFailure(new ApiError('Rejected', 400))),
    false
  );
  assert.deepEqual([...reserved], []);
  assert.deepEqual(deleted, ['/api/files/55']);
});

test('network, server, timeout, and abort failures retain reserved uploads through unmount cleanup', async () => {
  const ambiguousErrors: unknown[] = [
    new ApiError('Network failure', 0),
    new ApiError('Server failure', 500),
    new ApiError('Gateway failure', 502),
    new ApiError('Request timed out', 408),
    Object.assign(new Error('Request aborted'), { name: 'AbortError' }),
  ];

  for (const [index, error] of ambiguousErrors.entries()) {
    const url = `/api/files/${90 + index}`;
    const reserved = new Set([url]);
    const retained = new Set<string>();
    const committed = new Set<string>();
    const deleted: string[] = [];
    const lease = createUploadReservation({
      newUrls: [url],
      previousUrls: ['/api/files/89'],
      markCommitted: (fileUrl) => {
        committed.add(fileUrl);
        retained.delete(fileUrl);
      },
      retainNew: (fileUrl) => retained.add(fileUrl),
      release: (fileUrl) => reserved.delete(fileUrl),
      deleteNew: async (fileUrl) => {
        deleted.push(fileUrl);
      },
      deletePrevious: async () => {
        throw new Error('Previous file must not be deleted on rollback');
      },
    });

    assert.equal(await settleUploadReservationAfterParentFailure(lease, error), true);
    assert.deepEqual([...reserved], []);
    assert.deepEqual([...retained], [url]);
    assert.deepEqual([...committed], []);
    assert.deepEqual(deleted, []);
    assert.deepEqual(getUncommittedUploadedFileIds([url], [...committed, ...retained]), []);
  }
});

test('definite validation rejection cleans the new upload and preserves the previous attachment', async () => {
  const retained = new Set<string>();
  const deleted: string[] = [];
  const lease = createUploadReservation({
    newUrls: ['/api/files/100'],
    previousUrls: ['/api/files/99'],
    markCommitted: () => undefined,
    retainNew: (url) => retained.add(url),
    release: () => undefined,
    deleteNew: async (url) => {
      deleted.push(url);
    },
    deletePrevious: async (url) => {
      deleted.push(url);
    },
  });

  assert.equal(await settleUploadReservationAfterParentFailure(lease, new ApiError('Invalid input', 422)), false);
  assert.deepEqual([...retained], []);
  assert.deepEqual(deleted, ['/api/files/100']);
});

test('a later successful save commits a previously retained upload', async () => {
  const retained = new Set<string>(['/api/files/110']);
  const committed = new Set<string>();
  const release = () => undefined;
  const retriedReservation = createUploadReservation({
    newUrls: ['/api/files/110'],
    previousUrls: [],
    markCommitted: (url) => {
      committed.add(url);
      retained.delete(url);
    },
    retainNew: (url) => retained.add(url),
    release,
    deletePrevious: async () => undefined,
  });

  assert.equal(await retriedReservation.commit(), false);
  assert.deepEqual([...committed], ['/api/files/110']);
  assert.deepEqual([...retained], []);
  assert.deepEqual(getUncommittedUploadedFileIds(['/api/files/110'], [...committed, ...retained]), []);
});

test('a concurrent definite rollback cannot delete an upload retained by an ambiguous reservation', async () => {
  const url = '/api/files/115';
  const reserved = new Map<string, Set<symbol>>();
  const retained = new Set<string>();
  const deleted: string[] = [];
  const reservationOptions = () => {
    const token = Symbol('test-reservation');
    const tokens = reserved.get(url) ?? new Set<symbol>();
    tokens.add(token);
    reserved.set(url, tokens);
    return {
      newUrls: [url],
      previousUrls: [],
      markCommitted: () => undefined,
      retainNew: (fileUrl: string) => retained.add(fileUrl),
      release: (fileUrl: string) => {
        const active = reserved.get(fileUrl);
        active?.delete(token);
        if (active?.size === 0) reserved.delete(fileUrl);
      },
      deleteNew: async (fileUrl: string) => {
        if (retained.has(fileUrl) || hasActiveUploadReservation(fileUrl, reserved)) return;
        deleted.push(fileUrl);
      },
      deletePrevious: async () => undefined,
    };
  };
  const ambiguousLease = createUploadReservation(reservationOptions());
  const definiteLease = createUploadReservation(reservationOptions());

  assert.equal(ambiguousLease.retain(), true);
  assert.equal(await definiteLease.rollback(true), false);
  assert.deepEqual([...retained], [url]);
  assert.deepEqual(deleted, []);
});

test('Test A: ambiguous save then replacement defers retained A deletion until B save commits', async () => {
  const fileA = '/api/files/120';
  const fileB = '/api/files/121';
  const owned = new Set([fileA]);
  const committed = new Set<string>();
  const retained = new Set<string>();
  const reserved = new Map<string, Set<symbol>>();
  const deleted: string[] = [];

  const reserve = (newUrls: string[], previousUrls: string[]) => {
    const token = Symbol('test-reservation');
    for (const url of new Set([...newUrls, ...previousUrls])) {
      const tokens = reserved.get(url) ?? new Set<symbol>();
      tokens.add(token);
      reserved.set(url, tokens);
    }
    return createUploadReservation({
      newUrls,
      previousUrls,
      markCommitted: (url) => {
        committed.add(url);
        retained.delete(url);
      },
      retainNew: (url) => retained.add(url),
      release: (url) => {
        const tokens = reserved.get(url);
        tokens?.delete(token);
        if (tokens?.size === 0) reserved.delete(url);
      },
      deleteNew: async (url) => {
        if (committed.has(url) || retained.has(url) || hasActiveUploadReservation(url, reserved)) return;
        deleted.push(url);
      },
      deletePrevious: async (url) => {
        if (hasActiveUploadReservation(url, reserved)) return;
        deleted.push(url);
        owned.delete(url);
        committed.delete(url);
        retained.delete(url);
      },
    });
  };

  assert.equal(
    await settleUploadReservationAfterParentFailure(reserve([fileA], []), new ApiError('Network failure', 0)),
    true
  );
  assert.deepEqual([...retained], [fileA]);

  owned.add(fileB);
  const replacementPlan = getReplacementCleanupPlan(
    [fileA],
    [...owned],
    [...committed, ...retained],
    []
  );
  assert.deepEqual(replacementPlan, { deleteNow: [], deferDelete: [fileA] });
  assert.deepEqual(deleted, []);

  assert.equal(await reserve([fileB], replacementPlan.deferDelete).commit(), false);
  assert.deepEqual(deleted, [fileA]);
  assert.deepEqual([...committed], [fileB]);
  assert.deepEqual([...retained], []);
  assert.deepEqual(getUncommittedUploadedFileIds([fileB], [...committed, ...retained]), []);
});

test('Test B: failed replacement save preserves retained A and ambiguous B', async () => {
  const fileA = '/api/files/122';
  const fileB = '/api/files/123';
  const fileC = '/api/files/127';
  const retained = new Set<string>([fileA]);
  const deleted: string[] = [];
  const plan = getReplacementCleanupPlan([fileA], [fileA], [...retained], []);
  assert.deepEqual(plan, { deleteNow: [], deferDelete: [fileA] });

  const definiteLease = createUploadReservation({
    newUrls: [fileB],
    previousUrls: plan.deferDelete,
    markCommitted: () => undefined,
    retainNew: (url) => retained.add(url),
    release: () => undefined,
    deleteNew: async (url) => {
      deleted.push(url);
    },
    deletePrevious: async (url) => {
      deleted.push(url);
    },
  });

  assert.equal(
    await settleUploadReservationAfterParentFailure(definiteLease, new ApiError('Invalid input', 422)),
    false
  );
  assert.deepEqual([...retained], [fileA]);
  assert.deepEqual(deleted, [fileB]);

  const ambiguousLease = createUploadReservation({
    newUrls: [fileC],
    previousUrls: plan.deferDelete,
    markCommitted: () => undefined,
    retainNew: (url) => retained.add(url),
    release: () => undefined,
    deleteNew: async (url) => {
      deleted.push(url);
    },
    deletePrevious: async (url) => {
      deleted.push(url);
    },
  });
  assert.equal(
    await settleUploadReservationAfterParentFailure(ambiguousLease, new ApiError('Server failure', 500)),
    true
  );
  assert.deepEqual([...retained].sort(), [fileA, fileC]);
  assert.deepEqual(deleted, [fileB]);
});

test('Test C: unmount cleanup after selecting B never deletes retained A', () => {
  const fileA = '/api/files/124';
  const fileB = '/api/files/125';
  const owned = [fileA, fileB];
  const retained = [fileA];
  const replacementPlan = getReplacementCleanupPlan([fileA], owned, retained, []);

  assert.deepEqual(replacementPlan, { deleteNow: [], deferDelete: [fileA] });
  const cleanupIds = getUncommittedUploadedFileIds(
    owned,
    retained,
    []
  );
  assert.deepEqual(cleanupIds, [125]);
});

test('Test D: one successful reservation cannot delete A while another reservation still references it', async () => {
  const fileA = '/api/files/126';
  const retained = new Set([fileA]);
  const reserved = new Map<string, Set<symbol>>();
  const deleted: string[] = [];
  const reserveA = () => {
    const token = Symbol('test-reservation');
    const tokens = reserved.get(fileA) ?? new Set<symbol>();
    tokens.add(token);
    reserved.set(fileA, tokens);
    return createUploadReservation({
      newUrls: [],
      previousUrls: [fileA],
      markCommitted: () => undefined,
      retainNew: () => undefined,
      release: (url) => {
        const active = reserved.get(url);
        active?.delete(token);
        if (active?.size === 0) reserved.delete(url);
      },
      deletePrevious: async (url) => {
        if (hasActiveUploadReservation(url, reserved)) return;
        deleted.push(url);
      },
    });
  };
  const firstReservation = reserveA();
  const secondReservation = reserveA();
  const replacementPlan = getReplacementCleanupPlan(
    [fileA],
    [fileA],
    [...retained, ...reserved.keys()],
    []
  );

  assert.deepEqual(replacementPlan, { deleteNow: [], deferDelete: [fileA] });
  assert.equal(hasActiveUploadReservation(fileA, reserved), true);
  assert.equal(await firstReservation.commit(), false);
  assert.deepEqual(deleted, []);
  assert.deepEqual([...retained], [fileA]);
  assert.equal(reserved.get(fileA)?.size, 1);
  assert.equal(hasActiveUploadReservation(fileA, reserved), true);
});

test('reserved uploads survive unmount cleanup and their lease can commit after unmount', async () => {
  const reserved = new Set<string>();
  const committed = new Set<string>();
  const deleted: string[] = [];
  let mounted = true;
  const lease = createUploadReservation({
    newUrls: ['/api/files/60'],
    previousUrls: ['/api/files/59'],
    markCommitted: (url) => committed.add(url),
    release: (url) => reserved.delete(url),
    deletePrevious: async (url) => {
      deleted.push(url);
    },
  });
  reserved.add('/api/files/60');

  mounted = false;
  assert.deepEqual(
    getUncommittedUploadedFileIds(
      ['/api/files/60'],
      [...committed],
      [...reserved]
    ),
    []
  );
  assert.equal(await lease.commit(), false);
  assert.equal(mounted, false);
  assert.deepEqual([...committed], ['/api/files/60']);
  assert.deepEqual(deleted, ['/api/files/59']);
});

test('unreserved uncommitted uploads remain eligible for unmount cleanup', () => {
  assert.deepEqual(
    getUncommittedUploadedFileIds(['/api/files/70'], [], []),
    [70]
  );
});

test('reservation reports old-file cleanup failure without undoing new-file commit', async () => {
  const committed = new Set<string>();
  const lease = createUploadReservation({
    newUrls: ['/api/files/80'],
    previousUrls: ['/api/files/79'],
    markCommitted: (url) => committed.add(url),
    release: () => undefined,
    deletePrevious: async () => {
      throw new Error('delete failed');
    },
  });

  test('only clearly rejected client requests are eligible for cleanup', () => {
    for (const status of [400, 401, 403, 404, 413, 415, 422]) {
      assert.equal(shouldCleanupUploadAfterParentFailure(new ApiError('Rejected', status)), true);
    }
    for (const status of [0, 408, 409, 425, 429, 500, 502, 503]) {
      assert.equal(shouldCleanupUploadAfterParentFailure(new ApiError('Ambiguous', status)), false);
    }
    assert.equal(
      shouldCleanupUploadAfterParentFailure(Object.assign(new Error('Aborted'), { name: 'AbortError' })),
      false
    );
  });

  assert.equal(await lease.commit(), true);
  assert.deepEqual([...committed], ['/api/files/80']);
});

test('expired upload failures restart the upload while authorization failures do not retry', () => {
  assert.deepEqual(getUploadFailurePolicy(new ApiError('Expired', 410)), {
    restartUpload: true,
    retryable: true,
  });
  assert.deepEqual(getUploadFailurePolicy(new ApiError('Forbidden', 403)), {
    restartUpload: false,
    retryable: false,
  });
});

test('duplicate submissions are ignored while the first upload action is in flight', async () => {
  const lock = { current: false };
  let releaseFirst: (() => void) | undefined;
  let calls = 0;
  const first = runUploadExclusive(
    lock,
    () =>
      new Promise<void>((resolve) => {
        calls += 1;
        releaseFirst = resolve;
      })
  );
  const second = await runUploadExclusive(lock, async () => {
    calls += 1;
  });

  assert.equal(second, false);
  assert.equal(calls, 1);
  releaseFirst?.();
  assert.equal(await first, true);
  assert.equal(lock.current, false);
});

test('multiple selected files are processed sequentially', async () => {
  const completed: number[] = [];
  await processFilesSequentially([1, 2, 3], async (file) => {
    await Promise.resolve();
    completed.push(file);
  });
  assert.deepEqual(completed, [1, 2, 3]);
});

test('read-only and disabled fields do not render an active upload control; multiple mode is supported', () => {
  const common = {
    label: 'Attachment',
    category: 'KYC_DOCUMENT' as const,
    value: ['/api/files/7'],
    onChange: () => undefined,
  };

  const disabledMarkup = renderToStaticMarkup(
    React.createElement(FileUploadField, { ...common, disabled: true })
  );
  assert.match(disabledMarkup, /type="file"[^>]*disabled=""/);

  const readOnlyMarkup = renderToStaticMarkup(
    React.createElement(FileUploadField, { ...common, readOnly: true })
  );
  assert.doesNotMatch(readOnlyMarkup, /type="file"/);
  assert.doesNotMatch(readOnlyMarkup, /Remove Attachment/);

  const multipleMarkup = renderToStaticMarkup(
    React.createElement(FileUploadField, { ...common, multiple: true })
  );
  assert.match(multipleMarkup, /multiple=""/);
});
