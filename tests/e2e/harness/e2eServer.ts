import '../helpers/safeEnv.ts';
import http from 'node:http';
import process from 'node:process';
import { createFakeClock, DEFAULT_E2E_ISO, type FakeClock } from '../helpers/fakeClock.ts';
import { E2EClient } from '../helpers/httpClient.ts';
import { BASELINE_CREDENTIALS, seedBaselineFixtures, type SeedResult } from '../fixtures/seed.ts';
import { HarnessContext, type HarnessProviders, type HarnessSecrets } from './context.ts';
import { createE2EApp, type E2EAppBundle } from './e2eApp.ts';
import {
  MockFirebaseAuthSpy,
  MockR2Server,
  MockRazorpaySpy,
  MockResendSpy,
  MockWhatsAppSpy,
} from './mockProviders.ts';
import { InMemoryStore } from './store.ts';
import type { HarnessCapabilities, HarnessFlags, LoginActorRole } from './types.ts';

export interface TestHarness {
  readonly baseUrl: string;
  readonly capabilities: HarnessCapabilities;
  readonly clock: FakeClock;
  readonly store: InMemoryStore;
  readonly flags: HarnessFlags;
  readonly providers: HarnessProviders;
  readonly secrets: HarnessSecrets;
  seed: SeedResult;
  readonly services: E2EAppBundle['services'];
  client(): E2EClient;
  loginAs(actor: LoginActorRole): Promise<{
    client: E2EClient;
    user: Record<string, unknown>;
    organization: Record<string, unknown>;
    token?: string;
  }>;
  setFlag<K extends keyof HarnessFlags>(key: K, value: HarnessFlags[K]): void;
  setFlags(patch: Partial<HarnessFlags>): void;
  reset(options?: { reseed?: boolean; iso?: string }): SeedResult;
  close(): Promise<void>;
}

export async function createTestHarness(options?: {
  initialIso?: string;
  flags?: Partial<HarnessFlags>;
  seed?: boolean;
}): Promise<TestHarness> {
  const externalBaseUrl = process.env.PGMANTRA_E2E_BASE_URL?.trim();
  const clock = createFakeClock(options?.initialIso ?? DEFAULT_E2E_ISO);
  const store = new InMemoryStore();
  const providers: HarnessProviders = {
    r2: new MockR2Server(clock),
    resend: new MockResendSpy(),
    whatsapp: new MockWhatsAppSpy(),
    razorpay: new MockRazorpaySpy(),
    firebase: new MockFirebaseAuthSpy(),
  };
  const ctx = new HarnessContext({
    store,
    clock,
    providers,
    flags: options?.flags,
  });

  if (externalBaseUrl) {
    const seeded = seedBaselineFixtures(store, clock);
    const noopServices: E2EAppBundle['services'] = {
      enqueueRentReminders: () => 0,
      processNotificationOutbox: async () => ({
        processedCount: 0,
        sentCount: 0,
        deliveredCount: 0,
        failedCount: 0,
        skippedCount: 0,
      }),
      cleanupExpiredUploads: () => 0,
      runBillingCycleForOrg: () => ({ createdCount: 0, updatedOverdueCount: 0 }),
    };
    const harness: TestHarness = {
      baseUrl: externalBaseUrl.replace(/\/+$/, ''),
      capabilities: {
        inProcess: false,
        fakeClock: false,
        runtimeFlags: false,
        providerSpies: false,
        directStoreAccess: false,
      },
      clock,
      store,
      flags: ctx.flags,
      providers,
      secrets: ctx.secrets,
      seed: seeded,
      services: noopServices,
      client: () => new E2EClient(externalBaseUrl),
      async loginAs(actor) {
        const client = new E2EClient(externalBaseUrl);
        const creds =
          actor === 'admin'
            ? BASELINE_CREDENTIALS.admin
            : actor === 'manager'
              ? BASELINE_CREDENTIALS.manager
              : actor === 'tenant'
                ? BASELINE_CREDENTIALS.tenant
                : actor === 'ownerB'
                  ? BASELINE_CREDENTIALS.ownerB
                  : BASELINE_CREDENTIALS.owner;
        const res = await client.postJson<{
          user: Record<string, unknown>;
          organization: Record<string, unknown>;
          token?: string;
        }>('/api/auth/login', {
          identifier: creds.email,
          password: creds.password,
        });
        if (res.status !== 200) {
          throw new Error(`loginAs(${actor}) failed with ${res.status}: ${res.rawText}`);
        }
        return { client, user: res.body.user, organization: res.body.organization, token: res.body.token };
      },
      setFlag() {
        throw new Error('setFlag is unavailable when PGMANTRA_E2E_BASE_URL is set');
      },
      setFlags() {
        throw new Error('setFlags is unavailable when PGMANTRA_E2E_BASE_URL is set');
      },
      reset() {
        return seeded;
      },
      async close() {},
    };
    return harness;
  }

  await providers.r2.start();
  const { app, services } = createE2EApp(ctx);
  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    await providers.r2.stop();
    throw new Error('Failed to bind e2eApp port');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  let currentSeed =
    options?.seed === false ? ({} as SeedResult) : seedBaselineFixtures(store, clock);

  const harness: TestHarness = {
    baseUrl,
    capabilities: {
      inProcess: true,
      fakeClock: true,
      runtimeFlags: true,
      providerSpies: true,
      directStoreAccess: true,
    },
    clock,
    store,
    flags: ctx.flags,
    providers,
    secrets: ctx.secrets,
    get seed() {
      return currentSeed;
    },
    set seed(value: SeedResult) {
      currentSeed = value;
    },
    services,
    client() {
      return new E2EClient(baseUrl);
    },
    async loginAs(actor) {
      const client = new E2EClient(baseUrl);
      const creds =
        actor === 'admin'
          ? BASELINE_CREDENTIALS.admin
          : actor === 'manager'
            ? BASELINE_CREDENTIALS.manager
            : actor === 'tenant'
              ? BASELINE_CREDENTIALS.tenant
              : actor === 'ownerB'
                ? BASELINE_CREDENTIALS.ownerB
                : BASELINE_CREDENTIALS.owner;
      const res = await client.postJson<{
        user: Record<string, unknown>;
        organization: Record<string, unknown>;
        token?: string;
      }>('/api/auth/login', {
        identifier: creds.email,
        password: creds.password,
      });
      if (res.status !== 200) {
        throw new Error(`loginAs(${actor}) failed with ${res.status}: ${res.rawText}`);
      }
      return {
        client,
        user: res.body.user,
        organization: res.body.organization,
        token: res.body.token,
      };
    },
    setFlag(key, value) {
      ctx.flags[key] = value;
    },
    setFlags(patch) {
      Object.assign(ctx.flags, patch);
    },
    reset(resetOpts) {
      clock.reset(resetOpts?.iso);
      store.reset();
      ctx.resetFlags();
      if (options?.flags) {
        Object.assign(ctx.flags, options.flags);
      }
      providers.r2.clear();
      providers.resend.clear();
      providers.whatsapp.clear();
      providers.razorpay.clear();
      providers.firebase.clear();
      currentSeed =
        resetOpts?.reseed === false ? ({} as SeedResult) : seedBaselineFixtures(store, clock);
      return currentSeed;
    },
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      await providers.r2.stop();
    },
  };

  return harness;
}
