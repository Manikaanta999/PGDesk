import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

test('installed Drizzle migrator rolls back a failed migration transaction', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pgmantra-drizzle-offline-'));
  const migrationsFolder = path.join(root, 'drizzle');
  await mkdir(path.join(migrationsFolder, 'meta'), { recursive: true });
  await writeFile(path.join(migrationsFolder, 'meta', '_journal.json'), JSON.stringify({
    version: '7', dialect: 'postgresql', entries: [
      { idx: 0, version: '7', when: 1, tag: '0000_fixture', breakpoints: true },
    ],
  }));
  await writeFile(path.join(migrationsFolder, '0000_fixture.sql'), "SELECT 'FAIL_MIGRATION';\n");

  const events = [];
  const migrationError = Object.assign(new Error('simulated SQL failure'), { code: '23514' });
  class FixtureClient {
    async query(query) {
      const text = typeof query === 'string' ? query : query.text;
      if (/^\s*BEGIN\b/i.test(text)) events.push('begin');
      if (/^\s*COMMIT\b/i.test(text)) events.push('commit');
      if (/^\s*ROLLBACK\b/i.test(text)) events.push('rollback');
      if (text.includes('FAIL_MIGRATION')) throw migrationError;
      if (/select id, hash, created_at/i.test(text)) {
        return { rows: [{ id: 1, hash: 'base', created_at: 0 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    release() { events.push('release'); }
  }
  class FixturePool {
    async query(query, params) {
      return new FixtureClient().query(query, params);
    }
    async connect() { events.push('connect'); return new FixtureClient(); }
    async end() { events.push('end'); }
  }

  const pool = new FixturePool();
  try {
    await assert.rejects(
      migrate(drizzle(pool), { migrationsFolder }),
      (error) => error?.cause === migrationError
    );
  } finally {
    await pool.end();
    await rm(root, { recursive: true, force: true });
  }
  assert.deepEqual(events, ['connect', 'begin', 'rollback', 'release', 'end']);
  assert.equal(events.includes('commit'), false);
});
