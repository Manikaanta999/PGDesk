import './helpers/safeEnv.ts';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const tierArg = args.find((a) => a.startsWith('--tier='))?.split('=')[1];
const includeSmoke = args.includes('--include-smoke');

const rootDir = process.cwd();
const e2eDir = path.resolve(rootDir, 'tests', 'e2e');

function collectTestFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTestFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.e2e.test.ts')) {
      files.push(path.relative(rootDir, full));
    }
  }
  return files.sort((a, b) => a.localeCompare(b));
}

const targetTiers = tierArg ? [`tier${tierArg}`] : ['tier1', 'tier2', 'tier3', 'tier4'];
const discovered: string[] = [];

if (includeSmoke) {
  const smoke = path.join(e2eDir, 'harness', 'harness.smoke.e2e.test.ts');
  if (fs.existsSync(smoke)) {
    discovered.push(path.relative(rootDir, smoke));
  }
}

for (const tier of targetTiers) {
  discovered.push(...collectTestFiles(path.join(e2eDir, tier)));
}

if (discovered.length === 0) {
  console.log('No E2E test files found for selected tiers:', targetTiers.join(', '));
  process.exit(0);
}

console.log(`Running ${discovered.length} E2E test file(s):`);
for (const f of discovered) {
  console.log(` - ${f}`);
}

const tsxCli = path.resolve(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const env = { ...process.env };
delete env.DATABASE_URL;
env.SQL_HOST = '127.0.0.1';
env.SQL_PORT = '1';
env.SQL_DB_NAME = 'pgmantra_e2e_unused';
env.SQL_USER = 'pgmantra_e2e_unused';
env.SQL_PASSWORD = 'pgmantra_e2e_unused';
env.NODE_ENV = 'test';

const result = spawnSync(process.execPath, [tsxCli, '--test', ...discovered], {
  cwd: rootDir,
  env,
  stdio: 'inherit',
});

process.exit(result.status ?? 1);
