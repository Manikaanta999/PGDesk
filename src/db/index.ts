import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, types } from 'pg';
import { getDatabasePoolConfig } from './connection.ts';
import * as schema from './schema.ts';
import { logServerError } from '../server/safeLogger.ts';

// Parse PostgreSQL `timestamp without time zone` (OID 1114) as UTC so local server/browser
// timezones never apply the +05:30 IST offset twice.
types.setTypeParser(1114, (val: string) => new Date(`${val.replace(' ', 'T')}Z`));

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      ...getDatabasePoolConfig(),
      max: 10,
      connectionTimeoutMillis: 15000,
      // Initialize UTC session timezone sequentially before pg-pool releases a new client
      // to callers, preventing overlapping client.query() execution (pg@9 DeprecationWarning).
      verify: (client, done) => {
        client.query("SET TIME ZONE 'UTC'", (err) => {
          done(err);
        });
      },
    });

    global._postgresPool.on('error', (err: unknown) => {
      logServerError('db.pool_idle_client_error', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });
export { schema };
