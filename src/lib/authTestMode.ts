import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function isEnabled(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === 'true';
}

const authTestModeRequestedBeforeDotenv = isEnabled(process.env.PGDESK_AUTH_TEST_MODE);

if (authTestModeRequestedBeforeDotenv) {
  process.env.DOTENV_CONFIG_PATH = join(tmpdir(), `pgdesk-auth-test-${randomUUID()}.env`);
  process.env.VITE_PGDESK_AUTH_TEST_MODE = 'true';
} else {
  process.env.PGDESK_AUTH_TEST_MODE = 'false';
}

export function isLocalAuthTestMode(environment: NodeJS.ProcessEnv = process.env): boolean {
  return authTestModeRequestedBeforeDotenv || isEnabled(environment.PGDESK_AUTH_TEST_MODE);
}
