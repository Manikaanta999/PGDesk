import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import {
  getDatabasePoolConfig,
  getMigrationDatabaseCredentials,
  isLoopbackHost,
  parseDatabaseUrl,
  validateDatabaseTlsConfiguration,
} from './connection.ts';

function derLength(length: number): Buffer {
  if (length < 128) {
    return Buffer.from([length]);
  }
  const bytes: number[] = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derWrap(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSequence(items: Buffer[]): Buffer {
  return derWrap(0x30, Buffer.concat(items));
}

function derSet(items: Buffer[]): Buffer {
  return derWrap(0x31, Buffer.concat(items));
}

function derInteger(value: Buffer): Buffer {
  const normalized = value[0] & 0x80 ? Buffer.concat([Buffer.from([0x00]), value]) : value;
  return derWrap(0x02, normalized);
}

function derBitString(value: Buffer, unusedBits = 0): Buffer {
  return derWrap(0x03, Buffer.concat([Buffer.from([unusedBits]), value]));
}

function derOctetString(value: Buffer): Buffer {
  return derWrap(0x04, value);
}

function derNull(): Buffer {
  return Buffer.from([0x05, 0x00]);
}

function derBoolean(value: boolean): Buffer {
  return Buffer.from([0x01, 0x01, value ? 0xff : 0x00]);
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number);
  const encoded: number[] = [40 * parts[0] + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let v = parts[i];
    const chunks: number[] = [v & 0x7f];
    v >>= 7;
    while (v > 0) {
      chunks.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    encoded.push(...chunks);
  }
  return derWrap(0x06, Buffer.from(encoded));
}

function derUtf8String(value: string): Buffer {
  return derWrap(0x0c, Buffer.from(value, 'utf8'));
}

function derUtcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yy = pad(date.getUTCFullYear() % 100);
  const mm = pad(date.getUTCMonth() + 1);
  const dd = pad(date.getUTCDate());
  const hh = pad(date.getUTCHours());
  const min = pad(date.getUTCMinutes());
  const ss = pad(date.getUTCSeconds());
  return derWrap(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${min}${ss}Z`, 'ascii'));
}

function derContextSpecific(tagNumber: number, content: Buffer, constructed = true): Buffer {
  return derWrap((constructed ? 0xa0 : 0x80) | tagNumber, content);
}

function derName(commonName: string): Buffer {
  return derSequence([derSet([derSequence([derOid('2.5.4.3'), derUtf8String(commonName)])])]);
}

function derToPem(der: Buffer): string {
  const base64 = der.toString('base64');
  const lines = base64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`;
}

interface CertOptions {
  subjectCn: string;
  issuerCn: string;
  subjectPublicKey: crypto.KeyObject;
  issuerPrivateKey: crypto.KeyObject;
  isCa: boolean;
  sanDns?: string[];
  sanIp?: string[];
}

function createX509PemCertificate(options: CertOptions): string {
  const sha256WithRsa = derSequence([derOid('1.2.840.113549.1.1.11'), derNull()]);
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;

  const now = new Date();
  const notBefore = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const notAfter = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  const extensions: Buffer[] = [
    derSequence([
      derOid('2.5.29.19'),
      derBoolean(true),
      derOctetString(derSequence(options.isCa ? [derBoolean(true)] : [])),
    ]),
    derSequence([
      derOid('2.5.29.15'),
      derBoolean(true),
      derOctetString(
        options.isCa ? derBitString(Buffer.from([0x06]), 1) : derBitString(Buffer.from([0xa0]), 5),
      ),
    ]),
  ];

  if (!options.isCa) {
    extensions.push(
      derSequence([
        derOid('2.5.29.37'),
        derOctetString(derSequence([derOid('1.3.6.1.5.5.7.3.1')])),
      ]),
    );
  }

  const sanEntries: Buffer[] = [];
  for (const dns of options.sanDns ?? []) {
    sanEntries.push(derContextSpecific(2, Buffer.from(dns, 'ascii'), false));
  }
  for (const ip of options.sanIp ?? []) {
    sanEntries.push(derContextSpecific(7, Buffer.from(ip.split('.').map(Number)), false));
  }
  if (sanEntries.length > 0) {
    extensions.push(
      derSequence([derOid('2.5.29.17'), derOctetString(derSequence(sanEntries))]),
    );
  }

  const spki = options.subjectPublicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const tbsCertificate = derSequence([
    derContextSpecific(0, derInteger(Buffer.from([0x02])), true),
    derInteger(serial),
    sha256WithRsa,
    derName(options.issuerCn),
    derSequence([derUtcTime(notBefore), derUtcTime(notAfter)]),
    derName(options.subjectCn),
    spki,
    derContextSpecific(3, derSequence(extensions), true),
  ]);

  const signature = crypto.sign('sha256', tbsCertificate, options.issuerPrivateKey);
  const fullCert = derSequence([tbsCertificate, sha256WithRsa, derBitString(signature, 0)]);
  return derToPem(fullCert);
}

function createTestPki(options: { sanDns?: string[]; sanIp?: string[] }) {
  const caKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const serverKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

  const caCertPem = createX509PemCertificate({
    subjectCn: 'PGMantra-Test-CA',
    issuerCn: 'PGMantra-Test-CA',
    subjectPublicKey: caKeys.publicKey,
    issuerPrivateKey: caKeys.privateKey,
    isCa: true,
  });

  const serverCertPem = createX509PemCertificate({
    subjectCn: options.sanDns?.[0] ?? options.sanIp?.[0] ?? '127.0.0.1',
    issuerCn: 'PGMantra-Test-CA',
    subjectPublicKey: serverKeys.publicKey,
    issuerPrivateKey: caKeys.privateKey,
    isCa: false,
    sanDns: options.sanDns,
    sanIp: options.sanIp,
  });

  const serverKeyPem = serverKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

  return { caCertPem, serverCertPem, serverKeyPem };
}

function createSelfSignedLeaf(options: { sanIp?: string[]; sanDns?: string[] }) {
  const leafKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const certPem = createX509PemCertificate({
    subjectCn: 'untrusted-self-signed',
    issuerCn: 'untrusted-self-signed',
    subjectPublicKey: leafKeys.publicKey,
    issuerPrivateKey: leafKeys.privateKey,
    isCa: false,
    sanDns: options.sanDns,
    sanIp: options.sanIp,
  });
  const keyPem = leafKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  return { certPem, keyPem };
}

function buildPostgresAuthOkAndReady(): Buffer {
  const authOk = Buffer.from([0x52, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00]);
  const readyForQuery = Buffer.from([0x5a, 0x00, 0x00, 0x00, 0x05, 0x49]);
  return Buffer.concat([authOk, readyForQuery]);
}

async function startMockPostgresServer(options: {
  mode: 'reject-ssl' | 'tls';
  certPem?: string;
  keyPem?: string;
}) {
  let receivedSslRequest = false;
  let startupMessageBytes = 0;

  const server = net.createServer((socket) => {
    socket.on('error', () => {
      // Expected on abrupt TLS handshake failures
    });

    socket.once('data', (chunk) => {
      if (chunk.length >= 8 && chunk.readInt32BE(0) === 8 && chunk.readInt32BE(4) === 80877103) {
        receivedSslRequest = true;
      }

      if (options.mode === 'reject-ssl') {
        socket.write(Buffer.from('N', 'ascii'));
        socket.end();
        return;
      }

      socket.write(Buffer.from('S', 'ascii'));
      const tlsSocket = new tls.TLSSocket(socket, {
        isServer: true,
        cert: options.certPem,
        key: options.keyPem,
      });

      tlsSocket.on('error', () => {
        // Expected when client rejects untrusted/mismatched certs
      });

      tlsSocket.on('data', (startupChunk) => {
        startupMessageBytes += startupChunk.length;
        tlsSocket.write(buildPostgresAuthOkAndReady());
      });
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind mock PostgreSQL socket.');
  }

  return {
    port: address.port,
    getState: () => ({ receivedSslRequest, startupMessageBytes }),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

test('DATABASE_URL strips ssl* query params and enforces verified TLS without undefined ca key', () => {
  const parsed = parseDatabaseUrl({
    DATABASE_URL:
      'postgresql://pguser:pgpass@db.example.com:5433/pgdesk?sslmode=disable&ssl=false&sslcert=/tmp/c.pem&sslkey=/tmp/k.pem&sslrootcert=/tmp/r.pem&application_name=pgdesk',
  });
  assert.ok(parsed);
  assert.equal(parsed.searchParams.get('sslmode'), null);
  assert.equal(parsed.searchParams.get('ssl'), null);
  assert.equal(parsed.searchParams.get('sslcert'), null);
  assert.equal(parsed.searchParams.get('sslkey'), null);
  assert.equal(parsed.searchParams.get('sslrootcert'), null);
  assert.equal(parsed.searchParams.get('application_name'), 'pgdesk');

  const config = getDatabasePoolConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://pguser:pgpass@db.example.com/pgdesk?sslmode=no-verify',
  });
  assert.deepEqual(config.ssl, { rejectUnauthorized: true });
  assert.equal('ca' in (config.ssl as Record<string, unknown>), false);
});

test('local auth test mode uses only the approved local database and blocks migrations', () => {
  const environment = {
    PGDESK_AUTH_TEST_MODE: 'true',
    PGDESK_AUTH_TEST_CONNECTION_MODE: 'local-no-tls',
    PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL: 'true',
    PGDESK_AUTH_TEST_DATABASE_URL:
      'postgresql://pgmantra_test_user:test-password@127.0.0.1:5432/pgmantra_auth_test',
    DATABASE_URL: 'postgresql://app:password@neon.example.test/production',
    SQL_HOST: 'another.remote.example',
    SQL_DB_NAME: 'production',
    SQL_USER: 'app',
    SQL_PASSWORD: 'password',
  } as NodeJS.ProcessEnv;

  const config = getDatabasePoolConfig(environment);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 5432);
  assert.equal(config.database, 'pgmantra_auth_test');
  assert.equal(config.user, 'pgmantra_test_user');
  assert.equal(config.ssl, false);
  assert.equal(config.connectionString, undefined);

  assert.throws(
    () => getDatabasePoolConfig({ ...environment, PGDESK_AUTH_TEST_DATABASE_URL: undefined }),
    /PGDESK_AUTH_TEST_DATABASE_URL is required/
  );
  assert.throws(
    () =>
      getDatabasePoolConfig({
        ...environment,
        PGDESK_AUTH_TEST_DATABASE_URL:
          'postgresql://pgmantra_test_user:test-password@neon.example.test:5432/pgmantra_auth_test',
      }),
    /exact 127\.0\.0\.1:5432 URL authority/
  );
  assert.throws(
    () => getDatabasePoolConfig({ ...environment, NODE_ENV: 'production' }),
    /cannot run with NODE_ENV=production/
  );
  assert.throws(
    () => getMigrationDatabaseCredentials(environment),
    /migrations are disabled/
  );
});

test('SQL_HOST enforces verified TLS in production and for non-loopback hosts', () => {
  for (const nodeEnv of ['development', 'test', 'production']) {
    const config = getDatabasePoolConfig({
      NODE_ENV: nodeEnv,
      SQL_HOST: 'postgres.internal.example',
      SQL_DB_NAME: 'pgdesk',
      SQL_USER: 'pgdesk_app',
      SQL_PASSWORD: 'secret-password',
    });
    assert.equal(config.host, 'postgres.internal.example');
    assert.equal(config.port, 5432);
    assert.deepEqual(config.ssl, { rejectUnauthorized: true });
  }

  const prodLoopback = getDatabasePoolConfig({
    NODE_ENV: 'production',
    SQL_HOST: '127.0.0.1',
    SQL_DB_NAME: 'pgdesk',
    SQL_USER: 'pgdesk_app',
    SQL_PASSWORD: 'secret-password',
  });
  assert.deepEqual(prodLoopback.ssl, { rejectUnauthorized: true });
});

test('non-production loopback allows ssl: false unless CA or strict SSL mode is set', () => {
  for (const host of ['localhost', 'localhost.', '127.0.0.1', '127.0.1.5', '::1', '[::1]', '::ffff:127.0.0.1']) {
    assert.equal(isLoopbackHost(host), true, `Expected ${host} to be detected as loopback`);
    const config = getDatabasePoolConfig({
      NODE_ENV: 'development',
      SQL_HOST: host,
      SQL_DB_NAME: 'pgdesk',
      SQL_USER: 'pgdesk_app',
      SQL_PASSWORD: 'secret-password',
    });
    assert.equal(config.ssl, false);
  }

  assert.equal(isLoopbackHost('db'), false);
  assert.equal(isLoopbackHost('db.example.com'), false);
  assert.equal(isLoopbackHost('10.0.0.5'), false);

  const ipv6Config = getDatabasePoolConfig({
    NODE_ENV: 'test',
    SQL_HOST: '[::1]',
    SQL_DB_NAME: 'pgdesk',
    SQL_USER: 'pgdesk_app',
    SQL_PASSWORD: 'secret-password',
  });
  assert.equal(ipv6Config.host, '::1');
  assert.equal(ipv6Config.ssl, false);

  for (const strictEnv of [
    { SQL_SSL_MODE: 'verify-full' },
    { SQL_SSL_MODE: 'require' },
    { PGSSLMODE: 'verify-full' },
    { SQL_SSL: 'true' },
  ]) {
    const config = getDatabasePoolConfig({
      NODE_ENV: 'development',
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'pgdesk',
      SQL_USER: 'pgdesk_app',
      SQL_PASSWORD: 'secret-password',
      ...strictEnv,
    });
    assert.deepEqual(config.ssl, { rejectUnauthorized: true });
  }
});

test('SQL_PORT validates integer bounds 1..65535', () => {
  const valid = getDatabasePoolConfig({
    NODE_ENV: 'test',
    SQL_HOST: '127.0.0.1',
    SQL_PORT: '6543',
    SQL_DB_NAME: 'pgdesk',
    SQL_USER: 'pgdesk_app',
    SQL_PASSWORD: 'secret-password',
  });
  assert.equal(valid.port, 6543);

  for (const badPort of ['0', '65536', '-1', '5432.5', 'abc', '5432px']) {
    assert.throws(
      () =>
        getDatabasePoolConfig({
          NODE_ENV: 'test',
          SQL_HOST: '127.0.0.1',
          SQL_PORT: badPort,
          SQL_DB_NAME: 'pgdesk',
          SQL_USER: 'pgdesk_app',
          SQL_PASSWORD: 'secret-password',
        }),
      /SQL_PORT must be an integer between 1 and 65535/,
    );
  }
});

test('custom CA via PG_SSL_CA and PG_SSL_CA_FILE validates PEMs and rejects invalid configs', () => {
  const { caCertPem } = createTestPki({ sanIp: ['127.0.0.1'] });
  const escapedInline = caCertPem.trim().replace(/\n/g, '\\n');

  const inlineConfig = getDatabasePoolConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://pguser:pgpass@db.example.com/pgdesk',
    PG_SSL_CA: escapedInline,
  });
  assert.deepEqual(inlineConfig.ssl, {
    rejectUnauthorized: true,
    ca: caCertPem.trim(),
  });

  const tempDir = mkdtempSync(join(tmpdir(), 'pgdesk-ca-test-'));
  try {
    const caPath = join(tempDir, 'ca.crt');
    writeFileSync(caPath, caCertPem, 'utf8');

    const fileConfig = getDatabasePoolConfig({
      NODE_ENV: 'development',
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'pgdesk',
      SQL_USER: 'pgdesk_app',
      SQL_PASSWORD: 'secret-password',
      PG_SSL_CA_FILE: caPath,
    });
    assert.deepEqual(fileConfig.ssl, {
      rejectUnauthorized: true,
      ca: caCertPem.trim(),
    });

    assert.throws(
      () =>
        getDatabasePoolConfig({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://pguser:pgpass@db.example.com/pgdesk',
          PG_SSL_CA: caCertPem,
          PG_SSL_CA_FILE: caPath,
        }),
      /not both/,
    );

    const badCaPath = join(tempDir, 'bad-ca.crt');
    writeFileSync(badCaPath, 'NOT-A-VALID-CERTIFICATE', 'utf8');
    assert.throws(
      () =>
        getDatabasePoolConfig({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://pguser:pgpass@db.example.com/pgdesk',
          PG_SSL_CA_FILE: badCaPath,
        }),
      /valid PEM-encoded X\.509 certificate/,
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  assert.throws(
    () =>
      getDatabasePoolConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://pguser:pgpass@db.example.com/pgdesk',
        PG_SSL_CA_FILE: join(tmpdir(), 'nonexistent-pgdesk-ca-file-999.crt'),
      }),
    /PG_SSL_CA_FILE could not be read/,
  );

  for (const invalidPem of [
    'not-a-cert',
    '-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----',
    '-----BEGIN PRIVATE KEY-----\nYWJj\n-----END PRIVATE KEY-----',
  ]) {
    assert.throws(
      () =>
        getDatabasePoolConfig({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://pguser:pgpass@db.example.com/pgdesk',
          PG_SSL_CA: invalidPem,
        }),
      /valid PEM-encoded X\.509 certificate/,
    );
  }
});

test('insecure production TLS bypass attempts are rejected fail-closed', () => {
  const baseProdSqlEnv = {
    NODE_ENV: 'production',
    SQL_HOST: 'db',
    SQL_DB_NAME: 'pgdesk',
    SQL_USER: 'pgdesk_app',
    SQL_PASSWORD: 'secret-password',
  };
  const baseProdUrlEnv = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://pguser:pgpass@db.example.com/pgdesk',
  };

  for (const badMode of ['disable', 'allow', 'prefer', 'no-verify']) {
    assert.throws(() => getDatabasePoolConfig({ ...baseProdSqlEnv, PGSSLMODE: badMode }), /forbidden/i);
    assert.throws(() => getDatabasePoolConfig({ ...baseProdUrlEnv, PGSSLMODE: badMode }), /forbidden/i);
  }

  assert.throws(
    () => getDatabasePoolConfig({ ...baseProdSqlEnv, NODE_TLS_REJECT_UNAUTHORIZED: '0' }),
    /NODE_TLS_REJECT_UNAUTHORIZED=0 is forbidden/,
  );
  assert.throws(
    () => getDatabasePoolConfig({ ...baseProdUrlEnv, NODE_TLS_REJECT_UNAUTHORIZED: '0' }),
    /NODE_TLS_REJECT_UNAUTHORIZED=0 is forbidden/,
  );

  for (const flagEnv of [
    { SQL_SSL: 'false' },
    { SQL_SSL: '0' },
    { SQL_SSL: 'disable' },
    { SQL_SSL_MODE: 'disable' },
    { SQL_SSL_MODE: 'no-verify' },
    { SQL_ALLOW_INSECURE_SSL: 'true' },
    { SQL_ALLOW_INSECURE_INTERNAL_SSL: 'true' },
    { SQL_ALLOW_INSECURE_LOCAL_SSL: '1' },
  ]) {
    assert.throws(() => getDatabasePoolConfig({ ...baseProdSqlEnv, ...flagEnv }));
    assert.throws(() => getDatabasePoolConfig({ ...baseProdUrlEnv, ...flagEnv }));
  }

  assert.doesNotThrow(() =>
    validateDatabaseTlsConfiguration({
      ...baseProdUrlEnv,
    }),
  );

  assert.throws(
    () =>
      validateDatabaseTlsConfiguration({
        ...baseProdSqlEnv,
        PGSSLMODE: 'disable',
      }),
    /forbidden/i,
  );
});

test('getMigrationDatabaseCredentials enforces admin creds, normalizes IPv6, and matches TLS policy', () => {
  const urlCreds = getMigrationDatabaseCredentials({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://admin%40user:p%40ss%2Fword@[::1]:5433/pgdesk?sslmode=disable',
  });
  assert.equal(urlCreds.host, '::1');
  assert.equal(urlCreds.port, 5433);
  assert.equal(urlCreds.user, 'admin@user');
  assert.equal(urlCreds.password, 'p@ss/word');
  assert.equal(urlCreds.database, 'pgdesk');
  assert.deepEqual(urlCreds.ssl, { rejectUnauthorized: true });

  assert.throws(
    () =>
      getMigrationDatabaseCredentials({
        NODE_ENV: 'production',
        SQL_HOST: 'db',
        SQL_DB_NAME: 'pgdesk',
        SQL_USER: 'pgdesk_app',
        SQL_PASSWORD: 'app-password',
      }),
    /SQL_ADMIN_USER/,
  );

  assert.throws(
    () =>
      getMigrationDatabaseCredentials({
        NODE_ENV: 'production',
        SQL_HOST: 'db',
        SQL_DB_NAME: 'pgdesk',
        SQL_ADMIN_USER: 'pgdesk_admin',
        SQL_ADMIN_PASSWORD: 'admin-password',
        PGSSLMODE: 'disable',
      }),
    /forbidden/i,
  );

  const { caCertPem } = createTestPki({ sanDns: ['db'] });
  const prodMigrationCreds = getMigrationDatabaseCredentials({
    NODE_ENV: 'production',
    SQL_HOST: 'db',
    SQL_PORT: '5432',
    SQL_DB_NAME: 'pgdesk',
    SQL_ADMIN_USER: 'pgdesk_admin',
    SQL_ADMIN_PASSWORD: 'admin-password',
    PG_SSL_CA: caCertPem,
  });
  assert.equal(prodMigrationCreds.host, 'db');
  assert.equal(prodMigrationCreds.port, 5432);
  assert.deepEqual(prodMigrationCreds.ssl, {
    rejectUnauthorized: true,
    ca: caCertPem.trim(),
  });

  const drizzleConfigPath = fileURLToPath(new URL('./drizzle.config.ts', import.meta.url));
  const drizzleConfigSource = readFileSync(drizzleConfigPath, 'utf8');
  assert.equal(drizzleConfigSource.includes('getMigrationDatabaseCredentials'), true);
  assert.equal(drizzleConfigSource.includes('ssl: false'), false);
});

test('error messages never leak passwords, full DATABASE_URL, or PEM certificate bytes', () => {
  const secretPassword = 'UltraSecretDbPassword_987654';
  const badUrl = `postgresql://admin:${secretPassword}@db.example.com:99999/pgdesk`;
  assert.throws(
    () => getDatabasePoolConfig({ DATABASE_URL: badUrl }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message.includes(secretPassword), false);
      assert.equal(err.message.includes(badUrl), false);
      return true;
    },
  );

  const secretPemFragment = 'SUPER_SECRET_PEM_BODY_ABCXYZ';
  assert.throws(
    () =>
      getDatabasePoolConfig({
        NODE_ENV: 'production',
        DATABASE_URL: `postgresql://admin:${secretPassword}@db.example.com/pgdesk`,
        PG_SSL_CA: `-----BEGIN CERTIFICATE-----\n${secretPemFragment}\n-----END CERTIFICATE-----`,
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message.includes(secretPassword), false);
      assert.equal(err.message.includes(secretPemFragment), false);
      return true;
    },
  );
});

test('real pg.Pool TLS handshake fails closed when server rejects SSL with N', async () => {
  const server = await startMockPostgresServer({ mode: 'reject-ssl' });
  const pool = new Pool(
    getDatabasePoolConfig({
      NODE_ENV: 'production',
      SQL_HOST: '127.0.0.1',
      SQL_PORT: String(server.port),
      SQL_DB_NAME: 'pgdesk',
      SQL_USER: 'pgdesk_app',
      SQL_PASSWORD: 'secret-password',
    }),
  );

  try {
    await assert.rejects(() => pool.connect(), /does not support SSL/i);
    assert.equal(server.getState().receivedSslRequest, true);
    assert.equal(server.getState().startupMessageBytes, 0);
  } finally {
    await pool.end();
    await server.close();
  }
});

test('real pg.Pool TLS handshake rejects untrusted self-signed certificates', async () => {
  const selfSigned = createSelfSignedLeaf({ sanIp: ['127.0.0.1'] });
  const server = await startMockPostgresServer({
    mode: 'tls',
    certPem: selfSigned.certPem,
    keyPem: selfSigned.keyPem,
  });
  const pool = new Pool(
    getDatabasePoolConfig({
      NODE_ENV: 'production',
      SQL_HOST: '127.0.0.1',
      SQL_PORT: String(server.port),
      SQL_DB_NAME: 'pgdesk',
      SQL_USER: 'pgdesk_app',
      SQL_PASSWORD: 'secret-password',
    }),
  );

  try {
    await assert.rejects(() => pool.connect(), /self-signed certificate|unable to verify/i);
    assert.equal(server.getState().startupMessageBytes, 0);
  } finally {
    await pool.end();
    await server.close();
  }
});

test('real pg.Pool TLS handshake rejects SAN / hostname mismatch even with trusted CA', async () => {
  const wrongSanPki = createTestPki({ sanDns: ['wrong.example.test'] });
  const server = await startMockPostgresServer({
    mode: 'tls',
    certPem: wrongSanPki.serverCertPem,
    keyPem: wrongSanPki.serverKeyPem,
  });
  const pool = new Pool(
    getDatabasePoolConfig({
      NODE_ENV: 'production',
      SQL_HOST: '127.0.0.1',
      SQL_PORT: String(server.port),
      SQL_DB_NAME: 'pgdesk',
      SQL_USER: 'pgdesk_app',
      SQL_PASSWORD: 'secret-password',
      PG_SSL_CA: wrongSanPki.caCertPem,
    }),
  );

  try {
    await assert.rejects(
      () => pool.connect(),
      /IP: 127\.0\.0\.1 is not in the cert's list|hostname|altname/i,
    );
    assert.equal(server.getState().startupMessageBytes, 0);
  } finally {
    await pool.end();
    await server.close();
  }
});

test('real pg.Pool TLS handshake succeeds over PG_SSL_CA and PG_SSL_CA_FILE and sends StartupMessage', async () => {
  const validPki = createTestPki({ sanIp: ['127.0.0.1'] });
  const server = await startMockPostgresServer({
    mode: 'tls',
    certPem: validPki.serverCertPem,
    keyPem: validPki.serverKeyPem,
  });

  const tempDir = mkdtempSync(join(tmpdir(), 'pgdesk-tls-handshake-'));
  try {
    const caPath = join(tempDir, 'ca.crt');
    writeFileSync(caPath, validPki.caCertPem, 'utf8');

    for (const caEnv of [
      { PG_SSL_CA: validPki.caCertPem },
      { PG_SSL_CA_FILE: caPath },
    ]) {
      const pool = new Pool(
        getDatabasePoolConfig({
          NODE_ENV: 'production',
          SQL_HOST: '127.0.0.1',
          SQL_PORT: String(server.port),
          SQL_DB_NAME: 'pgdesk',
          SQL_USER: 'pgdesk_app',
          SQL_PASSWORD: 'secret-password',
          ...caEnv,
        }),
      );

      try {
        const client = await pool.connect();
        client.release();
      } finally {
        await pool.end();
      }
    }

    assert.equal(server.getState().receivedSslRequest, true);
    assert.ok(server.getState().startupMessageBytes > 0);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
    await server.close();
  }
});
