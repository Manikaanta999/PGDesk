import '../helpers/safeEnv.ts';
import crypto from 'node:crypto';
import http from 'node:http';
import { Buffer } from 'node:buffer';
import type { FakeClock } from '../helpers/fakeClock.ts';
import {
  resolveFirebaseAccount,
  type FirebaseAuthAccount,
  type FirebaseAuthRepository,
  type FirebaseAuthResolution,
} from '../../../src/middleware/firebaseAuth.ts';

export interface StoredR2Object {
  key: string;
  body: Buffer;
  contentType: string;
  uploadedAt: Date;
}

export class MockR2Server {
  private server: http.Server | null = null;
  private port = 0;
  private readonly objects = new Map<string, StoredR2Object>();
  private readonly signingSecret = 'pgmantra-e2e-mock-r2-signing-secret';
  private readonly clock: FakeClock;

  constructor(clock: FakeClock) {
    this.clock = clock;
  }

  async start(): Promise<string> {
    if (this.server) return this.baseUrl;
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => {
        const addr = this.server!.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed to bind MockR2Server port'));
          return;
        }
        this.port = addr.port;
        resolve();
      });
    });
    return this.baseUrl;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.port = 0;
    await new Promise<void>((resolve, reject) => {
      srv.close((err) => (err ? reject(err) : resolve()));
    });
  }

  get baseUrl(): string {
    if (!this.port) throw new Error('MockR2Server not started');
    return `http://127.0.0.1:${this.port}`;
  }

  clear(): void {
    this.objects.clear();
  }

  private signParams(method: string, key: string, expiresAtMs: number): string {
    return crypto
      .createHmac('sha256', this.signingSecret)
      .update(`${method}:${key}:${expiresAtMs}`)
      .digest('hex');
  }

  getPresignedUploadUrl(key: string, expiresSeconds = 300): string {
    const expiresAtMs = this.clock.nowMs() + expiresSeconds * 1000;
    const sig = this.signParams('PUT', key, expiresAtMs);
    const encodedKey = key.split('/').map(encodeURIComponent).join('/');
    return `${this.baseUrl}/r2/${encodedKey}?expires=${expiresAtMs}&sig=${sig}`;
  }

  getPresignedDownloadUrl(key: string, expiresSeconds = 600): string {
    const expiresAtMs = this.clock.nowMs() + expiresSeconds * 1000;
    const sig = this.signParams('GET', key, expiresAtMs);
    const encodedKey = key.split('/').map(encodeURIComponent).join('/');
    return `${this.baseUrl}/r2/${encodedKey}?expires=${expiresAtMs}&sig=${sig}`;
  }

  putObject(key: string, body: Buffer, contentType: string): void {
    this.objects.set(key, {
      key,
      body: Buffer.from(body),
      contentType,
      uploadedAt: this.clock.now(),
    });
  }

  headObject(key: string): { exists: boolean; sizeBytes?: number; contentType?: string } {
    const found = this.objects.get(key);
    if (!found) return { exists: false };
    return { exists: true, sizeBytes: found.body.length, contentType: found.contentType };
  }

  getObject(key: string): StoredR2Object | null {
    return this.objects.get(key) ?? null;
  }

  deleteObject(key: string): boolean {
    return this.objects.delete(key);
  }

  listKeys(): string[] {
    return Array.from(this.objects.keys());
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', this.baseUrl);
    if (!url.pathname.startsWith('/r2/')) {
      res.writeHead(404).end('Not found');
      return;
    }

    const key = decodeURIComponent(url.pathname.slice('/r2/'.length));
    const expires = Number(url.searchParams.get('expires') || '0');
    const sig = url.searchParams.get('sig') || '';
    const method = (req.method || 'GET').toUpperCase();

    if (!key || !expires || !sig) {
      res.writeHead(403).end('Missing signature');
      return;
    }
    if (this.clock.nowMs() > expires) {
      res.writeHead(403).end('Presigned URL expired');
      return;
    }
    const expectedSig = this.signParams(method, key, expires);
    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      res.writeHead(403).end('Invalid signature');
      return;
    }

    if (method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks);
      const contentType = String(req.headers['content-type'] || 'application/octet-stream');
      this.putObject(key, body, contentType);
      res.writeHead(200, { ETag: `"${crypto.createHash('md5').update(body).digest('hex')}"` });
      res.end();
      return;
    }

    if (method === 'GET') {
      const found = this.objects.get(key);
      if (!found) {
        res.writeHead(404).end('Object not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': found.contentType,
        'Content-Length': String(found.body.length),
      });
      res.end(found.body);
      return;
    }

    res.writeHead(405).end('Method not allowed');
  }
}

export interface RecordedEmail {
  id: string;
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
  templateName: string | null;
  idempotencyKey: string | null;
  headers: Record<string, string>;
  sentAt: Date;
}

export class MockResendSpy {
  readonly sent: RecordedEmail[] = [];
  private nextFailure: Error | null = null;
  private seq = 0;

  setNextFailure(error: Error | null): void {
    this.nextFailure = error;
  }

  clear(): void {
    this.sent.length = 0;
    this.nextFailure = null;
    this.seq = 0;
  }

  async send(input: {
    to: string;
    from: string;
    subject: string;
    html: string;
    text: string;
    templateName?: string;
    idempotencyKey?: string;
    headers?: Record<string, string>;
    now?: Date;
  }): Promise<{ messageId: string }> {
    if (this.nextFailure) {
      const err = this.nextFailure;
      this.nextFailure = null;
      throw err;
    }
    this.seq += 1;
    const messageId = `re_e2e_${this.seq}_${crypto.randomBytes(4).toString('hex')}`;
    this.sent.push({
      id: messageId,
      to: input.to,
      from: input.from,
      subject: input.subject,
      html: input.html,
      text: input.text,
      templateName: input.templateName ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      headers: input.headers ?? {},
      sentAt: input.now ?? new Date(),
    });
    return { messageId };
  }

  signWebhookPayload(
    rawBody: string | Buffer,
    secret: string,
    opts?: { svixId?: string; svixTimestamp?: string }
  ): { 'svix-id': string; 'svix-timestamp': string; 'svix-signature': string } {
    const svixId = opts?.svixId ?? `msg_${crypto.randomBytes(8).toString('hex')}`;
    const svixTimestamp = opts?.svixTimestamp ?? String(Math.floor(Date.now() / 1000));
    const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
    const secretBytes = secret.startsWith('whsec_')
      ? Buffer.from(secret.slice('whsec_'.length), 'base64')
      : Buffer.from(secret, 'utf8');
    const signedContent = `${svixId}.${svixTimestamp}.${bodyStr}`;
    const sig = crypto.createHmac('sha256', secretBytes).update(signedContent).digest('base64');
    return {
      'svix-id': svixId,
      'svix-timestamp': svixTimestamp,
      'svix-signature': `v1,${sig}`,
    };
  }

  verifyWebhookSignature(
    rawBody: string | Buffer,
    headers: { svixId?: string; svixTimestamp?: string; svixSignature?: string },
    secret: string
  ): boolean {
    if (!headers.svixId || !headers.svixTimestamp || !headers.svixSignature || !secret) {
      return false;
    }
    const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
    const secretBytes = secret.startsWith('whsec_')
      ? Buffer.from(secret.slice('whsec_'.length), 'base64')
      : Buffer.from(secret, 'utf8');
    const signedContent = `${headers.svixId}.${headers.svixTimestamp}.${bodyStr}`;
    const expected = crypto.createHmac('sha256', secretBytes).update(signedContent).digest('base64');

    const candidates = headers.svixSignature
      .split(' ')
      .map((part) => part.trim())
      .filter((part) => part.startsWith('v1,'))
      .map((part) => part.slice(3));

    for (const candidate of candidates) {
      const a = Buffer.from(candidate);
      const b = Buffer.from(expected);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        return true;
      }
    }
    return false;
  }
}

export interface RecordedWhatsAppMessage {
  id: string;
  to: string;
  type: 'template' | 'text';
  templateName?: string;
  variables?: string[];
  text?: string;
  endpointUrl: string;
  sentAt: Date;
}

export class MockWhatsAppSpy {
  readonly sent: RecordedWhatsAppMessage[] = [];
  private nextFailure: Error | null = null;
  private seq = 0;

  setNextFailure(error: Error | null): void {
    this.nextFailure = error;
  }

  clear(): void {
    this.sent.length = 0;
    this.nextFailure = null;
    this.seq = 0;
  }

  async send(input: {
    to: string;
    type: 'template' | 'text';
    templateName?: string;
    variables?: string[];
    text?: string;
    apiVersion?: string;
    phoneNumberId?: string;
    now?: Date;
  }): Promise<{ messageId: string }> {
    if (this.nextFailure) {
      const err = this.nextFailure;
      this.nextFailure = null;
      throw err;
    }
    this.seq += 1;
    const messageId = `wamid.e2e.${this.seq}.${crypto.randomBytes(4).toString('hex')}`;
    const version = input.apiVersion || 'v21.0';
    const phoneId = input.phoneNumberId || '100000000000001';
    this.sent.push({
      id: messageId,
      to: input.to,
      type: input.type,
      templateName: input.templateName,
      variables: input.variables,
      text: input.text,
      endpointUrl: `https://graph.facebook.com/${version}/${phoneId}/messages`,
      sentAt: input.now ?? new Date(),
    });
    return { messageId };
  }

  signWebhookPayload(rawBody: string | Buffer, appSecret: string): { 'x-hub-signature-256': string } {
    const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
    const hex = crypto.createHmac('sha256', appSecret).update(buf).digest('hex');
    return { 'x-hub-signature-256': `sha256=${hex}` };
  }

  verifyWebhookSignature(rawBody: string | Buffer, signatureHeader: string | undefined, appSecret: string): boolean {
    if (!signatureHeader || !signatureHeader.startsWith('sha256=') || !appSecret) return false;
    const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
    const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(buf).digest('hex')}`;
    const a = Buffer.from(signatureHeader);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
}

export class MockRazorpaySpy {
  private seq = 0;
  readonly ordersCreated: Array<{ orderId: string; amountInPaise: number; receipt: string }> = [];

  clear(): void {
    this.seq = 0;
    this.ordersCreated.length = 0;
  }

  createOrder(input: { amountInPaise: number; currency?: string; receipt: string }): {
    gatewayOrderId: string;
    amountInPaise: number;
    currency: 'INR';
  } {
    this.seq += 1;
    const gatewayOrderId = `order_e2e_${this.seq}_${crypto.randomBytes(4).toString('hex')}`;
    this.ordersCreated.push({
      orderId: gatewayOrderId,
      amountInPaise: input.amountInPaise,
      receipt: input.receipt,
    });
    return {
      gatewayOrderId,
      amountInPaise: input.amountInPaise,
      currency: 'INR',
    };
  }

  signPayment(orderId: string, paymentId: string, keySecret: string): string {
    return crypto.createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
  }

  verifyPaymentSignature(params: {
    orderId: string;
    paymentId: string;
    signature: string;
    keySecret: string;
  }): boolean {
    if (!params.orderId || !params.paymentId || !params.signature || !params.keySecret) return false;
    const expected = this.signPayment(params.orderId, params.paymentId, params.keySecret);
    const a = Buffer.from(params.signature);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  signWebhook(rawBody: string | Buffer, webhookSecret: string): string {
    const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
    return crypto.createHmac('sha256', webhookSecret).update(buf).digest('hex');
  }

  verifyWebhookSignature(rawBody: string | Buffer, signature: string | undefined, webhookSecret: string): boolean {
    if (!signature || !webhookSecret) return false;
    const expected = this.signWebhook(rawBody, webhookSecret);
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
}

export class MockFirebaseAuthSpy {
  readonly revokedUids: string[] = [];
  private forceRevocationFailure = false;

  setRevocationFailure(fail: boolean): void {
    this.forceRevocationFailure = fail;
  }

  clear(): void {
    this.revokedUids.length = 0;
    this.forceRevocationFailure = false;
  }

  issueTestToken(uid: string, email: string, emailVerified = true): string {
    return `fb-token:${uid}:${email}:${emailVerified ? 'true' : 'false'}`;
  }

  verifyIdToken(token: string): { uid: string; email: string; email_verified: boolean } | null {
    if (!token.startsWith('fb-token:')) return null;
    const rest = token.slice('fb-token:'.length);
    const parts = rest.split(':');
    if (parts.length < 3) return null;
    const uid = parts[0]?.trim();
    const verifiedRaw = parts[parts.length - 1]?.trim().toLowerCase();
    const email = parts.slice(1, -1).join(':').trim().toLowerCase();
    if (!uid || !email) return null;
    if (this.revokedUids.includes(uid)) return null;
    return {
      uid,
      email,
      email_verified: verifiedRaw === 'true',
    };
  }

  async revokeRefreshTokens(uid: string): Promise<{ ok: boolean }> {
    if (this.forceRevocationFailure) return { ok: false };
    this.revokedUids.push(uid);
    return { ok: true };
  }

  async resolveAccount(
    idToken: string,
    repository: FirebaseAuthRepository
  ): Promise<FirebaseAuthResolution | null> {
    const decoded = this.verifyIdToken(idToken);
    if (!decoded) return null;
    return resolveFirebaseAccount(
      {
        uid: decoded.uid,
        email: decoded.email,
        emailVerified: decoded.email_verified,
      },
      repository
    );
  }
}

export type { FirebaseAuthAccount };
