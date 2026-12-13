import './safeEnv.ts';
import { Buffer } from 'node:buffer';

export interface StoredCookie {
  name: string;
  value: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string | null;
  path: string;
  maxAge: number | null;
  expires: string | null;
  raw: string;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: string | Uint8Array;
  origin?: string;
  omitOrigin?: boolean;
  referer?: string;
  redirect?: 'follow' | 'manual';
  ip?: string;
}

export interface HttpResponse<T = unknown> {
  status: number;
  headers: Headers;
  body: T;
  rawText: string;
  setCookies: StoredCookie[];
  location: string | null;
}

function parseSetCookieHeader(rawHeader: string): StoredCookie | null {
  const parts = rawHeader.split(';').map((p) => p.trim());
  const first = parts[0];
  if (!first) return null;
  const eqIdx = first.indexOf('=');
  if (eqIdx <= 0) return null;
  const name = first.slice(0, eqIdx).trim();
  const value = decodeURIComponent(first.slice(eqIdx + 1).trim());

  let httpOnly = false;
  let secure = false;
  let sameSite: string | null = null;
  let path = '/';
  let maxAge: number | null = null;
  let expires: string | null = null;

  for (const attr of parts.slice(1)) {
    const [kRaw, ...vParts] = attr.split('=');
    const k = kRaw.trim().toLowerCase();
    const v = vParts.join('=').trim();
    if (k === 'httponly') httpOnly = true;
    else if (k === 'secure') secure = true;
    else if (k === 'samesite') sameSite = v || null;
    else if (k === 'path') path = v || '/';
    else if (k === 'max-age') {
      const parsed = Number(v);
      maxAge = Number.isFinite(parsed) ? parsed : null;
    } else if (k === 'expires') {
      expires = v || null;
    }
  }

  return {
    name,
    value,
    httpOnly,
    secure,
    sameSite,
    path,
    maxAge,
    expires,
    raw: rawHeader,
  };
}

export class E2EClient {
  readonly baseUrl: string;
  private readonly cookieJar = new Map<string, StoredCookie>();
  private bearerToken: string | null = null;
  private defaultHeaders: Record<string, string> = {};

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  withBearer(token: string): this {
    this.bearerToken = token;
    return this;
  }

  clearBearer(): this {
    this.bearerToken = null;
    return this;
  }

  clearCookies(): this {
    this.cookieJar.clear();
    return this;
  }

  clearAuth(): this {
    this.bearerToken = null;
    this.cookieJar.clear();
    return this;
  }

  setHeader(name: string, value: string): this {
    this.defaultHeaders[name] = value;
    return this;
  }

  removeHeader(name: string): this {
    delete this.defaultHeaders[name];
    return this;
  }

  getCookie(name: string): StoredCookie | undefined {
    return this.cookieJar.get(name);
  }

  getCookies(): StoredCookie[] {
    return Array.from(this.cookieJar.values());
  }

  private buildUrl(pathOrUrl: string): string {
    if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
    const normalized = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
    return `${this.baseUrl}${normalized}`;
  }

  private applyCookiesFromResponse(headers: Headers): StoredCookie[] {
    const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
    const rawCookies = typeof getSetCookie === 'function' ? getSetCookie.call(headers) : [];
    const parsedCookies: StoredCookie[] = [];

    for (const raw of rawCookies) {
      const parsed = parseSetCookieHeader(raw);
      if (!parsed) continue;
      parsedCookies.push(parsed);
      const expiredByMaxAge = parsed.maxAge !== null && parsed.maxAge <= 0;
      const expiredByDate = parsed.expires !== null && Date.parse(parsed.expires) <= 0;
      if (expiredByMaxAge || expiredByDate || parsed.value === '') {
        this.cookieJar.delete(parsed.name);
      } else {
        this.cookieJar.set(parsed.name, parsed);
      }
    }
    return parsedCookies;
  }

  private buildHeaders(method: string, opts?: RequestOptions): Record<string, string> {
    const headers: Record<string, string> = { ...this.defaultHeaders };

    if (this.cookieJar.size > 0) {
      headers['Cookie'] = Array.from(this.cookieJar.values())
        .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
        .join('; ');
    }

    if (this.bearerToken && !opts?.headers?.['Authorization'] && !opts?.headers?.['authorization']) {
      headers['Authorization'] = `Bearer ${this.bearerToken}`;
    }

    const isWriteMethod = !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
    if (isWriteMethod && !opts?.omitOrigin) {
      headers['Origin'] = opts?.origin ?? this.baseUrl;
    }
    if (opts?.referer) {
      headers['Referer'] = opts.referer;
    }
    if (opts?.ip) {
      headers['X-Forwarded-For'] = opts.ip;
    }

    if (opts?.headers) {
      for (const [k, v] of Object.entries(opts.headers)) {
        headers[k] = v;
      }
    }

    return headers;
  }

  async request<T = unknown>(method: string, path: string, opts?: RequestOptions): Promise<HttpResponse<T>> {
    const upperMethod = method.toUpperCase();
    const headers = this.buildHeaders(upperMethod, opts);
    let bodyToSend: string | Uint8Array | undefined;

    if (opts?.rawBody !== undefined) {
      bodyToSend = opts.rawBody;
    } else if (opts?.body !== undefined) {
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
      bodyToSend = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }

    const response = await fetch(this.buildUrl(path), {
      method: upperMethod,
      headers,
      body: bodyToSend as BodyInit | undefined,
      redirect: opts?.redirect ?? 'manual',
    });

    const setCookies = this.applyCookiesFromResponse(response.headers);
    const rawText = await response.text();
    const contentType = response.headers.get('content-type') || '';

    let parsedBody: unknown = rawText;
    if (contentType.includes('application/json')) {
      try {
        parsedBody = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsedBody = rawText;
      }
    }

    return {
      status: response.status,
      headers: response.headers,
      body: parsedBody as T,
      rawText,
      setCookies,
      location: response.headers.get('location'),
    };
  }

  async getJson<T = Record<string, unknown>>(path: string, opts?: RequestOptions): Promise<HttpResponse<T>> {
    return this.request<T>('GET', path, opts);
  }

  async postJson<T = Record<string, unknown>>(
    path: string,
    body?: unknown,
    opts?: Omit<RequestOptions, 'body'>
  ): Promise<HttpResponse<T>> {
    return this.request<T>('POST', path, { ...opts, body });
  }

  async patchJson<T = Record<string, unknown>>(
    path: string,
    body?: unknown,
    opts?: Omit<RequestOptions, 'body'>
  ): Promise<HttpResponse<T>> {
    return this.request<T>('PATCH', path, { ...opts, body });
  }

  async putJson<T = Record<string, unknown>>(
    path: string,
    body?: unknown,
    opts?: Omit<RequestOptions, 'body'>
  ): Promise<HttpResponse<T>> {
    return this.request<T>('PUT', path, { ...opts, body });
  }

  async deleteJson<T = Record<string, unknown>>(
    path: string,
    body?: unknown,
    opts?: Omit<RequestOptions, 'body'>
  ): Promise<HttpResponse<T>> {
    return this.request<T>('DELETE', path, { ...opts, body });
  }

  async getText(path: string, opts?: RequestOptions): Promise<HttpResponse<string>> {
    const res = await this.request<string>('GET', path, opts);
    return { ...res, body: res.rawText };
  }

  async getBuffer(
    path: string,
    opts?: RequestOptions
  ): Promise<{ status: number; headers: Headers; buffer: Buffer; location: string | null }> {
    const headers = this.buildHeaders('GET', opts);
    const response = await fetch(this.buildUrl(path), {
      method: 'GET',
      headers,
      redirect: opts?.redirect ?? 'manual',
    });
    this.applyCookiesFromResponse(response.headers);
    const arr = await response.arrayBuffer();
    return {
      status: response.status,
      headers: response.headers,
      buffer: Buffer.from(arr),
      location: response.headers.get('location'),
    };
  }
}
